import type { CellError, RowValues } from './types';

/** "Employee #", "employee_number", "Employee Number" → "employeenumber". */
export const normalizeHeader = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Lookup key for names: case and extra spaces ignored. */
export const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Dates as exports write them: YYYY-MM-DD, M/D/YYYY (US), or YYYY/M/D. Returns ISO or the input
 * unchanged (the schema then reports it). Two-digit years are not guessed.
 */
export function normalizeDate(v: string): string {
  const s = v.trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return iso(+m[3]!, +m[1]!, +m[2]!) ?? s;
  m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!) ?? s;
  return s;
}

/** A YYYY-MM-DD string that is not a calendar date (2024-02-30); the app's schemas only check the shape. */
export function impossibleDate(v: string | undefined): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? '').trim());
  return !!m && iso(+m[1]!, +m[2]!, +m[3]!) === null;
}

function iso(y: number, mo: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** zod issues → cell errors; `fieldFor` maps a schema path to the import field key. */
export function issuesToErrors(issues: readonly { path: readonly PropertyKey[]; message: string }[], fieldFor: (path: string) => string = (p) => p): CellError[] {
  const out: CellError[] = [];
  const seen = new Set<string>();
  for (const i of issues) {
    const field = fieldFor(String(i.path[0] ?? ''));
    if (seen.has(field)) continue;
    seen.add(field);
    out.push({ field, message: plainMessage(i.message) });
  }
  return out;
}

/** zod's developer wording rewritten for people. */
function plainMessage(m: string): string {
  if (/^Invalid input: expected (string|number), received (undefined|null)/.test(m)) return 'Required';
  if (/^Invalid email/.test(m)) return 'Not a valid email address';
  if (/^Invalid option/.test(m)) return 'Not one of the allowed values';
  return m;
}

/** A blank cell is "no value". */
export const blank = (v: string | undefined): boolean => v === undefined || v.trim() === '';

/** Compares stored and incoming values (dates and numbers compared as text). */
export function sameValue(a: unknown, b: unknown): boolean {
  const n = (x: unknown) => (x === undefined || x === null || x === '' ? null : x instanceof Date ? x.toISOString().slice(0, 10) : String(x));
  const x = n(a);
  const y = n(b);
  if (x !== null && y !== null && /^-?\d+(\.\d+)?$/.test(x) && /^-?\d+(\.\d+)?$/.test(y)) return Number(x) === Number(y);
  return x === y;
}

/** The keys of `values` that differ from `current`. */
export function changedKeys(current: Record<string, unknown>, values: RowValues, keys: readonly string[]): string[] {
  return keys.filter((k) => k in values && !sameValue(current[k], values[k]));
}

/** Plain JSON copy of a row (dates as YYYY-MM-DD, numerics as numbers where they parse). */
export function snapshot(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = row[k];
    out[k] = v instanceof Date ? v.toISOString().slice(0, 10) : (v ?? null);
  }
  return out;
}
