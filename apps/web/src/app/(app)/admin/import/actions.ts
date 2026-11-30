'use server';
import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { countPlan, CSV_LIMITS, decodeCsv, importTarget, parseCsv, planRows, suggestMapping, type Mapping, type PlanCounts } from '@soma/importers';
import { z } from 'zod';
import type { WizardCommitResult } from '@/components/wizard/types';
import { getRequestContext, withCtxDb } from '@/server/context';
import { availableTargets, checkBatch, importDbError, loadBatch, mappingSchema } from '@/server/imports';

/**
 * Server actions for the CSV import wizard (/admin/import). The file is parsed here, on the server,
 * with size limits; the draft, the plan and the queueing go through SQL functions that check the
 * target's permission department-wide; the commit itself runs in the worker as the signed-in user.
 */

export type UploadResult =
  | { ok: false; message: string }
  | { ok: true; message: string; batchId: string; fileName: string; headers: string[]; rowCount: number; mapping: Mapping };

const ALLOWED_TYPES = new Set(['', 'text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel', 'text/comma-separated-values']);

export async function uploadImportFile(form: FormData): Promise<UploadResult> {
  const ctx = await getRequestContext();
  const target = importTarget(String(form.get('target') ?? ''));
  if (!target || !availableTargets(ctx).includes(target)) return { ok: false, message: 'Choose what to import first.' };
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: 'Choose a CSV file.' };
  if (file.size > CSV_LIMITS.maxBytes) return { ok: false, message: `The file is larger than ${CSV_LIMITS.maxBytes / 1024 / 1024} MB. Split it into smaller files.` };
  if (!/\.(csv|txt)$/i.test(file.name) || !ALLOWED_TYPES.has(file.type)) {
    return { ok: false, message: 'Upload a .csv file. In Excel or Google Sheets, use Save As / Download → CSV.' };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = decodeCsv(bytes);
  if (!text.ok) return { ok: false, message: text.error };
  const csv = parseCsv(text.text);
  if (!csv.ok) return { ok: false, message: csv.error };
  const fileName = file.name.replace(/[^\w .()-]/g, '_').slice(0, 200) || 'import.csv';
  try {
    const batchId = await withCtxDb(ctx, async (tx) => {
      const [r] = await tx<{ id: string }[]>`
        select app.create_import_draft(${target.key}, ${target.permission}, ${fileName},
          ${createHash('sha256').update(bytes).digest('hex')}, ${csv.headers}::text[], ${tx.json(csv.rows)}) as id`;
      return r!.id;
    });
    return {
      ok: true,
      message: `Read ${csv.rows.length} row${csv.rows.length === 1 ? '' : 's'} and ${csv.headers.length} columns.`,
      batchId, fileName, headers: csv.headers, rowCount: csv.rows.length, mapping: suggestMapping(target, csv.headers),
    };
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}

export type CellProblem = { row: number; field: string; column: string; value: string; message: string };
export type PreviewResult =
  | { ok: false; message: string; problems?: string[] }
  | { ok: true; total: number; valid: number; invalid: number; problems: CellProblem[]; sample: { row: number; values: Record<string, string> }[] };

const MAX_PROBLEMS = 300;

/** Step 4: validates every row and lists problems by row and cell (capped for the page). */
export async function previewImport(batchId: string, mapping: unknown): Promise<PreviewResult> {
  const ctx = await getRequestContext();
  try {
    return await withCtxDb(ctx, async (tx) => {
      const c = await checkBatch(tx, ctx, batchId, mapping);
      if (!c.ok) return c;
      const columnFor = Object.fromEntries(Object.entries(c.mapping).map(([h, f]) => [f, h]));
      const problems: CellProblem[] = [];
      for (const ch of c.checks) {
        for (const e of ch.errors) {
          if (problems.length >= MAX_PROBLEMS) break;
          const column = columnFor[e.field] ?? '';
          const index = c.batch.headers.indexOf(column);
          problems.push({ row: ch.row, field: e.field, column, value: index >= 0 ? (c.cells[ch.row - 1]?.[index] ?? '') : '', message: e.message });
        }
      }
      const invalid = c.checks.filter((x) => !x.values).length;
      const sample = c.checks.filter((x) => x.values).slice(0, 5).map((x) => ({
        row: x.row,
        values: Object.fromEntries(Object.entries(x.values!).map(([k, v]) => [k, v === null ? '' : String(v)])),
      }));
      return { ok: true as const, total: c.checks.length, valid: c.checks.length - invalid, invalid, problems, sample };
    });
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}

export type DryRunResult =
  | { ok: false; message: string; problems?: string[] }
  | { ok: true; counts: PlanCounts; rows: { row: number; planned: string; message: string | null }[] };

/** Step 5: what each row would do now (nothing is written). */
export async function dryRunImport(batchId: string, mapping: unknown): Promise<DryRunResult> {
  const ctx = await getRequestContext();
  try {
    return await withCtxDb(ctx, async (tx) => {
      const c = await checkBatch(tx, ctx, batchId, mapping);
      if (!c.ok) return c;
      const planned = await planRows(tx, c.target, c.checks);
      return {
        ok: true as const,
        counts: countPlan(planned),
        rows: planned.filter((p) => p.planned !== 'create').slice(0, 200).map((p) => ({ row: p.row, planned: p.planned, message: p.message })),
      };
    });
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}

const commitSchema = z.object({ batchId: z.uuid(), mapping: mappingSchema, templateId: z.union([z.uuid(), z.literal('')]).optional() });

/**
 * Step 6: validates and plans again (the data may have changed since the dry run), stores the plan
 * and queues the background job. Queueing the same batch twice does nothing more.
 */
export async function commitImport(input: unknown): Promise<WizardCommitResult> {
  const parsed = commitSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Upload a file and choose the columns first.' };
  const { batchId, mapping, templateId } = parsed.data;
  const ctx = await getRequestContext();
  try {
    const r = await withCtxDb(ctx, async (tx) => {
      const c = await checkBatch(tx, ctx, batchId, mapping);
      if (!c.ok) return c;
      const planned = await planRows(tx, c.target, c.checks);
      await tx`select set_config('app.reason', ${`CSV import: ${c.batch.file_name}`}, true)`;
      await tx`select app.queue_import_batch(${batchId}::uuid, ${tx.json(c.mapping)}, ${templateId || null}::uuid,
        ${tx.json(planned.map((p) => ({ row: p.row, planned: p.planned, data: p.values, message: p.message })) as never)})`;
      return { ok: true as const, counts: countPlan(planned) };
    });
    if (!r.ok) return { ok: false, message: r.problems?.length ? `${r.message} ${r.problems.join(' ')}` : r.message };
    revalidatePath('/admin/import');
    return {
      ok: true,
      message: 'The import has started. It runs in the background; you can leave this page.',
      id: batchId,
      href: `/admin/import/${batchId}`,
      details: r.counts,
    };
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}

const templateSchema = z.object({ batchId: z.uuid(), name: z.string().trim().min(1, 'Name the template').max(80), mapping: mappingSchema });

/** Saves the current column choices under a name for next time (same name = replace). */
export async function saveImportTemplate(input: unknown): Promise<{ ok: boolean; message: string; id?: string }> {
  const parsed = templateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Name the template' };
  const ctx = await getRequestContext();
  try {
    return await withCtxDb(ctx, async (tx) => {
      const batch = await loadBatch(tx, parsed.data.batchId);
      const target = batch && importTarget(batch.target);
      if (!target) return { ok: false, message: 'Upload a file first.' };
      const mapping = Object.fromEntries(Object.entries(parsed.data.mapping).filter(([, f]) => f !== ''));
      const [r] = await tx<{ id: string }[]>`
        select app.save_import_template(${target.key}, ${target.permission}, ${parsed.data.name}, ${tx.json(mapping)}) as id`;
      return { ok: true, message: `Saved as "${parsed.data.name}".`, id: r!.id };
    });
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}

/** Queues reversing a finished import (batch page). */
export async function undoImport(batchId: string): Promise<{ ok: boolean; message: string }> {
  if (!z.uuid().safeParse(batchId).success) return { ok: false, message: 'Unknown import.' };
  const ctx = await getRequestContext();
  try {
    await withCtxDb(ctx, async (tx) => {
      const batch = await loadBatch(tx, batchId);
      const target = batch && importTarget(batch.target);
      if (!target || !availableTargets(ctx).includes(target)) throw new Error('not allowed');
      await tx`select set_config('app.reason', 'Undo of a CSV import', true)`;
      await tx`select app.request_import_undo(${batchId}::uuid)`;
    });
    revalidatePath(`/admin/import/${batchId}`);
    return { ok: true, message: 'Undo started. Records it created are archived and its changes reversed where nothing has changed since.' };
  } catch (e) {
    return { ok: false, message: /not allowed/.test(String(e)) ? 'You cannot undo this import.' : importDbError(e) };
  }
}

/** Sets an unfinished upload aside (kept, marked discarded). */
export async function discardImportDraft(batchId: string): Promise<{ ok: boolean; message: string }> {
  if (!z.uuid().safeParse(batchId).success) return { ok: false, message: 'Unknown import.' };
  const ctx = await getRequestContext();
  try {
    await withCtxDb(ctx, (tx) => tx`select app.discard_import_draft(${batchId}::uuid)`);
    return { ok: true, message: 'Upload discarded.' };
  } catch (e) {
    return { ok: false, message: importDbError(e) };
  }
}
