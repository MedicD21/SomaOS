import 'server-only';
import { IMPORT_TARGETS, importTarget, mappingProblems, validateRows, type ImportTarget, type Mapping, type RowCheck } from '@soma/importers';
import { z } from 'zod';
import type { RequestContext } from './context';
import { friendlyDbError } from './actions';
import { check } from './context';
import type { Tx } from './db';

/** Import targets the caller may use: module on and the target's permissions held. */
export function availableTargets(ctx: RequestContext): ImportTarget[] {
  return IMPORT_TARGETS.filter(
    (t) =>
      (t.module === 'admin' || ctx.tenant.enabledModules.includes(t.module)) &&
      [t.permission, ...(t.alsoNeeds ?? [])].every((p) => check(ctx, p).allowed),
  );
}

export const mappingSchema = z.record(z.string().max(200), z.string().max(60)).refine((m) => Object.keys(m).length <= 100);

export type DraftBatch = {
  id: string;
  target: string;
  file_name: string;
  headers: string[];
  row_count: number;
  status: string;
  created_by: string;
};

/** A batch the caller can see (RLS: same department and holds the target's permission). */
export async function loadBatch(tx: Tx, id: string): Promise<DraftBatch | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [b] = await tx<DraftBatch[]>`
    select id, target, file_name, headers, row_count, status, created_by from import_batches where id = ${id}`;
  return b ?? null;
}

export async function loadCells(tx: Tx, batchId: string): Promise<string[][]> {
  const rows = await tx<{ cells: string[] }[]>`select cells from import_rows where batch_id = ${batchId} order by row_number`;
  return rows.map((r) => r.cells);
}

export type CheckedBatch =
  | { ok: false; message: string; problems?: string[] }
  | { ok: true; batch: DraftBatch; target: ImportTarget; mapping: Mapping; cells: string[][]; checks: RowCheck[] };

/**
 * Loads the caller's draft, checks the mapping and validates every row with the target's validator.
 * The target always comes from the stored batch, never from the browser.
 */
export async function checkBatch(tx: Tx, ctx: RequestContext, batchId: string, rawMapping: unknown): Promise<CheckedBatch> {
  const batch = await loadBatch(tx, batchId);
  if (!batch) return { ok: false, message: 'That upload was not found. Upload the file again.' };
  if (batch.status !== 'draft') return { ok: false, message: 'That file has already been imported or discarded. Upload it again to start a new import.' };
  if (batch.created_by !== ctx.userId) return { ok: false, message: 'Only the person who uploaded the file can import it.' };
  const target = importTarget(batch.target);
  if (!target || !availableTargets(ctx).includes(target)) return { ok: false, message: 'You cannot import this kind of record.' };
  const parsed = mappingSchema.safeParse(rawMapping);
  if (!parsed.success) return { ok: false, message: 'Choose how the columns map to fields.' };
  const mapping = Object.fromEntries(Object.entries(parsed.data).filter(([, f]) => f !== ''));
  const problems = mappingProblems(target, batch.headers, mapping);
  if (problems.length) return { ok: false, message: 'The column choices need fixing.', problems };
  const cells = await loadCells(tx, batch.id);
  const refs = await target.loadRefs(tx);
  return { ok: true, batch, target, mapping, cells, checks: validateRows(target, batch.headers, cells, mapping, refs) };
}

/** Plain-English messages raised by the import SQL functions; anything else goes through friendlyDbError. */
const IMPORT_MESSAGES =
  /^(not allowed: (department-wide|only the person)|unknown import|the file (has no rows|is too large)|import at most|every row needs|only a (draft|finished) import|that import can no longer|choose how the columns|the import plan|name the template|the mapping must)/i;

export function importDbError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return IMPORT_MESSAGES.test(msg) ? msg.charAt(0).toUpperCase() + msg.slice(1) : friendlyDbError(e);
}
