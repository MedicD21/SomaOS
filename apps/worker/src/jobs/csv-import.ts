import type postgres from 'postgres';
import { importErrorMessage, importTarget, type ImportTarget, type RowValues, type Tx, type UndoInput } from '@soma/importers';
import { z } from 'zod';

/**
 * Commit and undo jobs for the CSV import wizard (tables import_batches / import_rows).
 *
 * The worker connects with a privileged role, but every record a row writes is written AS THE USER
 * who queued (or undid) the batch: each row runs in its own transaction with that user's claims and
 * `role authenticated`, so RLS, the SQL functions' scope checks and the audit trigger apply exactly
 * as on the admin pages, and app.tenant_id() re-checks that the user is still an active member.
 * The row's result is recorded in the same transaction (after `reset role`), so a crash or retry
 * never applies a row twice: only rows still `pending` are processed.
 */

export const CSV_IMPORT_KIND = 'csv-import';
export const CSV_IMPORT_UNDO_KIND = 'csv-import-undo';

const payloadSchema = z.object({ batch_id: z.uuid() });

type Batch = { id: string; tenant_id: string; target: string; permission: string; file_name: string; status: string; created_by: string; undo_requested_by: string | null };

class NotAllowed extends Error {}

async function asUser<T>(tx: Tx, userId: string, tenantId: string, reason: string, fn: () => Promise<T>): Promise<T> {
  const claims = JSON.stringify({ sub: userId, tenant_id: tenantId, role: 'authenticated' });
  await tx`select set_config('request.jwt.claims', ${claims}, true), set_config('app.reason', ${reason}, true)`;
  await tx`set local role authenticated`;
  const result = await fn();
  await tx`reset role`;
  return result;
}

async function requireAllowed(tx: Tx, target: ImportTarget): Promise<void> {
  for (const permission of [target.permission, ...(target.alsoNeeds ?? [])]) {
    const [r] = await tx<{ ok: boolean }[]>`select app.tenant_id() is not null and app.has_permission_dept(${permission}) as ok`;
    if (!r?.ok) throw new NotAllowed(`You no longer hold ${permission} for the whole department, so the rest of the import was stopped.`);
  }
}

async function loadBatch(sql: postgres.Sql, payload: unknown): Promise<{ batch: Batch; target: ImportTarget } | { batch: Batch | null; target: null }> {
  const { batch_id } = payloadSchema.parse(payload);
  const [batch] = await sql<Batch[]>`
    select id, tenant_id, target, permission, file_name, status, created_by, undo_requested_by from import_batches where id = ${batch_id}`;
  if (!batch) return { batch: null, target: null };
  const target = importTarget(batch.target);
  // The permission stored on the batch must be the registry's; otherwise nothing runs.
  if (!target || target.permission !== batch.permission) return { batch, target: null };
  return { batch, target };
}

async function finish(sql: postgres.Sql, batchId: string, status: string, error: string | null): Promise<void> {
  await sql`
    update import_batches
    set status = ${status}, error = ${error}, finished_at = case when ${status} in ('committed', 'failed') then clock_timestamp() else finished_at end,
        undone_at = case when ${status} = 'undone' then clock_timestamp() else undone_at end,
        counts = (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from import_rows where batch_id = ${batchId} group by status) c)
    where id = ${batchId}`;
}

/** Writes every pending row of a queued batch. Safe to run again: finished rows are left alone. */
export async function runCsvImport(sql: postgres.Sql, payload: unknown): Promise<void> {
  const { batch, target } = await loadBatch(sql, payload);
  if (!batch || !['queued', 'running'].includes(batch.status)) return;
  if (!target) return finish(sql, batch.id, 'failed', 'This import type is not available.');
  await sql`update import_batches set status = 'running', started_at = coalesce(started_at, clock_timestamp()) where id = ${batch.id}`;
  const reason = `CSV import: ${batch.file_name}`;
  const rows = await sql<{ id: string; data: RowValues }[]>`
    select id, data from import_rows where batch_id = ${batch.id} and status = 'pending' order by row_number`;
  for (const row of rows) {
    try {
      await sql.begin(async (tx) => {
        const r = await asUser(tx, batch.created_by, batch.tenant_id, reason, async () => {
          await requireAllowed(tx, target);
          return target.write(tx, row.data);
        });
        await tx`
          update import_rows set status = ${r.status}, entity_id = ${r.entityId}, before = ${r.before ? tx.json(r.before as never) : null},
            after = ${r.after ? tx.json(r.after as never) : null}, message = ${r.message}, processed_at = clock_timestamp()
          where id = ${row.id} and status = 'pending'`;
      });
    } catch (e) {
      if (e instanceof NotAllowed) {
        await sql`update import_rows set status = 'failed', message = ${e.message}, processed_at = clock_timestamp()
                  where batch_id = ${batch.id} and status = 'pending'`;
        return finish(sql, batch.id, 'failed', e.message);
      }
      await sql`update import_rows set status = 'failed', message = ${importErrorMessage(e)}, processed_at = clock_timestamp()
                where id = ${row.id} and status = 'pending'`;
    }
  }
  await finish(sql, batch.id, 'committed', null);
}

/** Reverses a batch's created and updated rows, newest first, where that is still safe. */
export async function runCsvImportUndo(sql: postgres.Sql, payload: unknown): Promise<void> {
  const { batch, target } = await loadBatch(sql, payload);
  if (!batch || batch.status !== 'undoing' || !batch.undo_requested_by) return;
  if (!target) return finish(sql, batch.id, 'failed', 'This import type is not available.');
  const reason = `Undo of CSV import: ${batch.file_name}`;
  const rows = await sql<{ id: string; status: 'created' | 'updated'; entity_id: string; before: UndoInput['before']; after: UndoInput['after'] }[]>`
    select id, status, entity_id, before, after from import_rows
    where batch_id = ${batch.id} and status in ('created', 'updated') and entity_id is not null order by row_number desc`;
  for (const row of rows) {
    try {
      await sql.begin(async (tx) => {
        const r = await asUser(tx, batch.undo_requested_by!, batch.tenant_id, reason, async () => {
          await requireAllowed(tx, target);
          return target.undo(tx, { status: row.status, entityId: row.entity_id, before: row.before, after: row.after });
        });
        await tx`update import_rows set status = ${r.status}, message = ${r.message}, processed_at = clock_timestamp()
                 where id = ${row.id} and status = ${row.status}`;
      });
    } catch (e) {
      if (e instanceof NotAllowed) {
        await sql`update import_batches set status = 'committed', error = ${e.message} where id = ${batch.id}`;
        return;
      }
      await sql`update import_rows set message = ${`Could not undo: ${importErrorMessage(e)}`} where id = ${row.id}`;
    }
  }
  await finish(sql, batch.id, 'undone', null);
}
