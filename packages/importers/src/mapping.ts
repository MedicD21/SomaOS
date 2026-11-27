import type { ImportTarget, RawRow } from './types';
import { normalizeHeader } from './util';

/** Column heading → field key ("" or missing = ignore the column). */
export type Mapping = Record<string, string>;

/** Suggests a field for each heading by name; each field is used once (first matching column wins). */
export function suggestMapping(target: Pick<ImportTarget, 'fields'>, headers: readonly string[]): Mapping {
  const used = new Set<string>();
  const out: Mapping = {};
  for (const h of headers) {
    const n = normalizeHeader(h);
    const field = target.fields.find((f) => !used.has(f.key) && [f.key, f.label, ...f.aliases].some((a) => normalizeHeader(a) === n));
    out[h] = field?.key ?? '';
    if (field) used.add(field.key);
  }
  return out;
}

/** Problems with a mapping (plain English); empty when it can be used. */
export function mappingProblems(target: Pick<ImportTarget, 'fields' | 'matchAnyOf'>, headers: readonly string[], mapping: Mapping): string[] {
  const problems: string[] = [];
  const known = new Map(target.fields.map((f) => [f.key, f]));
  const counts = new Map<string, number>();
  for (const [h, f] of Object.entries(mapping)) {
    if (!f) continue;
    if (!headers.includes(h)) problems.push(`The column "${h}" is not in the file.`);
    if (!known.has(f)) problems.push(`Unknown field "${f}".`);
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  for (const [f, n] of counts) if (n > 1) problems.push(`${known.get(f)?.label ?? f} is chosen for ${n} columns. Choose it for one column only.`);
  for (const f of target.fields) if (f.required && !counts.has(f.key)) problems.push(`Choose the column that holds ${f.label}.`);
  if (target.matchAnyOf && !target.matchAnyOf.some((k) => counts.has(k))) {
    const labels = target.matchAnyOf.map((k) => known.get(k)?.label ?? k);
    problems.push(`Choose a column for ${labels.join(' or ')}, so existing records can be found.`);
  }
  return problems;
}

/** One CSV row → mapped cells by field key (only mapped fields are present). */
export function applyMapping(headers: readonly string[], row: readonly string[], mapping: Mapping): RawRow {
  const out: RawRow = {};
  headers.forEach((h, i) => {
    const f = mapping[h];
    if (f) out[f] = row[i] ?? '';
  });
  return out;
}
