import { applyMapping, type Mapping } from './mapping';
import type { CellError, ImportTarget, PlannedAction, RowValues, Tx } from './types';

/** One row after validation: its values, or why it cannot be imported. `row` is 1-based (header excluded). */
export type RowCheck = { row: number; values: RowValues | null; errors: CellError[] };

/**
 * Validates every row with the target's validator (the app's own zod schemas) and refuses rows that
 * repeat a key already used earlier in the same file (e.g. the same employee number twice).
 */
export function validateRows<R>(target: ImportTarget<R>, headers: readonly string[], rows: readonly (readonly string[])[], mapping: Mapping, refs: R): RowCheck[] {
  const firstRowFor = new Map<string, number>();
  return rows.map((cells, i) => {
    const row = i + 1;
    const v = target.validate(applyMapping(headers, cells, mapping), refs);
    if (!v.ok) return { row, values: null, errors: v.errors };
    for (const key of target.fileKeys?.(v.values) ?? []) {
      const first = firstRowFor.get(key);
      if (first !== undefined) return { row, values: null, errors: [{ field: '', message: `Same ${key} as row ${first}` }] };
      firstRowFor.set(key, row);
    }
    return { row, values: v.values, errors: [] };
  });
}

export type PlannedRow = { row: number; planned: PlannedAction; values: RowValues | null; entityId: string | null; message: string | null };
export type PlanCounts = Record<PlannedAction, number>;

/** Dry run: what each valid row would do now (read-only). Invalid rows are planned as errors. */
export async function planRows(tx: Tx, target: ImportTarget, checks: readonly RowCheck[]): Promise<PlannedRow[]> {
  const out: PlannedRow[] = [];
  for (const c of checks) {
    if (!c.values) {
      out.push({ row: c.row, planned: 'error', values: null, entityId: null, message: c.errors.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message)).join('; ') });
      continue;
    }
    const p = await target.plan(tx, c.values);
    out.push({ row: c.row, planned: p.action, values: c.values, entityId: p.entityId, message: p.message });
  }
  return out;
}

export function countPlan(rows: readonly { planned: PlannedAction }[]): PlanCounts {
  const counts: PlanCounts = { create: 0, update: 0, skip: 0, error: 0 };
  for (const r of rows) counts[r.planned]++;
  return counts;
}

/** Database errors in words a department admin can act on (SQL functions already word theirs). */
export function importErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/duplicate key/.test(msg)) {
    if (/employee_number/.test(msg)) return 'Another member already has that employee number.';
    if (/sku/.test(msg)) return 'Another item already has that SKU.';
    return 'That key or name is already in use.';
  }
  if (/row-level security|permission denied/.test(msg)) return 'You do not have permission to make that change.';
  if (/violates check constraint/.test(msg)) return 'A value is not allowed for that field.';
  if (/violates foreign key/.test(msg)) return 'A referenced record no longer exists.';
  return msg.length > 300 ? `${msg.slice(0, 297)}...` : msg;
}
