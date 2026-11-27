import { z } from 'zod';
import { keySchema, labelSchema, optionalUuid } from './common';
import { keyFromLabel } from './people';

export const CHECKLIST_KINDS = ['pass_fail', 'number', 'text', 'choice'] as const;
export type ChecklistKind = (typeof CHECKLIST_KINDS)[number];
export const CHOICE_RESULTS = ['pass', 'warn', 'fail'] as const;
export type ChoiceResult = (typeof CHOICE_RESULTS)[number];
/** One answer of a multiple-choice item: pass, warn or fail, optionally asking for a comment. */
export type ChecklistOption = { key: string; label: string; result: ChoiceResult; requires_comment?: boolean };
export type ChecklistItem = { key: string; label: string; kind: ChecklistKind; required: boolean; options?: ChecklistOption[] };

/** A choice answer is stored as the option key and an optional comment. */
export type ChoiceAnswer = { choice: string; comment?: string };
export type ChecklistAnswer = string | number | ChoiceAnswer;

/**
 * One item per line: `Label | kind | required`. kind is pass_fail (default), number or text;
 * add `optional` to make an item skippable. Keys are made from the labels.
 */
export function parseChecklistItems(text: string): { ok: true; items: ChecklistItem[] } | { ok: false; error: string } {
  const items: ChecklistItem[] = [];
  const used = new Set<string>();
  for (const [n, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [labelPart, kindPart, reqPart] = line.split('|').map((p) => p.trim());
    const label = labelPart ?? '';
    const kind = (kindPart || 'pass_fail') as ChecklistKind;
    if (!label || label.length > 200) return { ok: false, error: `Line ${n + 1}: enter a label of up to 200 characters.` };
    if (!(['pass_fail', 'number', 'text'] as readonly string[]).includes(kind)) return { ok: false, error: `Line ${n + 1}: the type must be pass_fail, number or text.` };
    const base = keyFromLabel(label);
    let key = base;
    for (let i = 2; used.has(key); i++) key = `${base.slice(0, 36)}_${i}`;
    used.add(key);
    items.push({ key, label, kind, required: (reqPart ?? 'required') !== 'optional' });
  }
  if (items.length === 0) return { ok: false, error: 'Add at least one item.' };
  if (items.length > 200) return { ok: false, error: 'A checklist can have at most 200 items.' };
  return { ok: true, items };
}

export const checklistItemsToText = (items: ChecklistItem[]): string =>
  items.map((i) => `${i.label} | ${i.kind}${i.required ? '' : ' | optional'}`).join('\n');

export const checklistOptionSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/, 'Invalid option key'),
  label: z.string().trim().min(1, 'Name every option').max(100, 'Keep option names under 100 characters'),
  result: z.enum(CHOICE_RESULTS, 'Mark each option pass, warn or fail'),
  requires_comment: z.boolean().optional(),
});

export const checklistItemSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Invalid item key'),
    label: z.string().trim().min(1, 'Name every item').max(200, 'Keep item names under 200 characters'),
    kind: z.enum(CHECKLIST_KINDS, 'Choose an answer type'),
    required: z.boolean(),
    options: z.array(checklistOptionSchema).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'choice') {
      const opts = v.options ?? [];
      if (opts.length < 2 || opts.length > 20) ctx.addIssue({ code: 'custom', path: ['options'], message: `${v.label}: give 2 to 20 options` });
      if (new Set(opts.map((o) => o.key)).size !== opts.length) ctx.addIssue({ code: 'custom', path: ['options'], message: `${v.label}: option names must differ` });
    } else if (v.options && v.options.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: `${v.label}: only multiple-choice items have options` });
    }
  })
  .transform((v): ChecklistItem => (v.kind === 'choice' ? v : { key: v.key, label: v.label, kind: v.kind, required: v.required }));

/** Items from the checklist builder (a JSON array): 1 to 200 entries with unique keys. */
export function parseChecklistItemsJson(json: string): { ok: true; items: ChecklistItem[] } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, error: 'The checklist items could not be read.' };
  }
  const parsed = z.array(checklistItemSchema).safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the items.' };
  const items = parsed.data;
  if (items.length === 0) return { ok: false, error: 'Add at least one item.' };
  if (items.length > 200) return { ok: false, error: 'A checklist can have at most 200 items.' };
  if (new Set(items.map((i) => i.key)).size !== items.length) return { ok: false, error: 'Two items have the same name.' };
  return { ok: true, items };
}

/** A unique key for a new item or option, made from its label. */
export function uniqueKey(label: string, used: Iterable<string>): string {
  const taken = new Set(used);
  let base = keyFromLabel(label);
  if (!/^[a-z]/.test(base)) base = `k_${base}`.slice(0, 40).replace(/_+$/, '') || 'item';
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 36)}_${i}`;
  return key;
}

export const checklistTemplateSchema = z
  .object({
    label: labelSchema,
    key: keySchema.optional().or(z.literal('')),
    assetTypeId: optionalUuid,
    logFailure: z.coerce.boolean().optional(),
    items: z.string(),
  })
  .transform((v, ctx) => {
    const parsed = v.items.trim().startsWith('[') ? parseChecklistItemsJson(v.items) : parseChecklistItems(v.items);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', path: ['items'], message: parsed.error });
      return z.NEVER;
    }
    return { label: v.label, key: v.key || keyFromLabel(v.label), assetTypeId: v.assetTypeId, logFailure: v.logFailure ?? true, items: parsed.items };
  });

/**
 * Reads a completion form: field `answer.<key>` per item, plus `comment.<key>` for multiple-choice
 * items. Blank answers are omitted.
 */
export function answersFromForm(items: ChecklistItem[], form: FormData): Record<string, ChecklistAnswer> {
  const out: Record<string, ChecklistAnswer> = {};
  for (const i of items) {
    const raw = String(form.get(`answer.${i.key}`) ?? '').trim();
    if (raw === '') continue;
    if (i.kind === 'choice') {
      const comment = String(form.get(`comment.${i.key}`) ?? '').trim();
      out[i.key] = comment ? { choice: raw, comment } : { choice: raw };
    } else out[i.key] = i.kind === 'number' ? Number(raw) : raw;
  }
  return out;
}

/** The option chosen in a choice answer, for showing past completions. */
export function choiceOf(item: ChecklistItem, answer: ChecklistAnswer | undefined): { option: ChecklistOption; comment?: string } | undefined {
  if (item.kind !== 'choice' || answer === undefined) return undefined;
  const key = typeof answer === 'object' ? answer.choice : String(answer);
  const option = item.options?.find((o) => o.key === key);
  if (!option) return undefined;
  return { option, comment: typeof answer === 'object' ? answer.comment : undefined };
}

export const completeChecklistSchema = z.object({
  templateId: z.uuid(),
  assetId: optionalUuid,
  orgUnitId: optionalUuid,
  stockLocationId: optionalUuid,
  note: z.string().trim().max(500).optional().transform((v) => v || null),
});
