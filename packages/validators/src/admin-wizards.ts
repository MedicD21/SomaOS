import { z } from 'zod';
import { isPermission } from '@soma/auth';
import { keySchema, labelSchema } from './common';
import { CS_LOCATION_KINDS } from './custody';
import { DOCUMENT_KINDS } from './document';
import type { FormField, FormFieldType } from './form';
import { keyFromLabel } from './people';

/**
 * Step schemas for the documents, forms, custody and roles wizards, and the module policies they
 * save (`app.save_module_policy`). Each step schema validates the answers as the browser holds them
 * (strings from inputs, "" for "none"); the server re-validates before writing.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const blankDate = z.union([isoDate, z.literal(''), z.null()]).optional().transform((v) => v || null);
const blank = (max: number, msg?: string) => z.string().trim().max(max, msg).optional().transform((v) => v || null);
const intIn = (min: number, max: number, msg: string) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v), z.number(msg).int(msg).min(min, msg).max(max, msg));
const ids = z.array(z.uuid()).max(100).default([]);

// Audiences ----------------------------------------------------------------------------------

/** "Everyone" or a mix of stations (and below), roles, ranks and shifts. */
const audienceFields = {
  audience: z.enum(['all', 'custom']).default('all'),
  orgUnitIds: ids,
  roleIds: ids,
  rankIds: ids,
  shiftIds: ids,
};
type AudienceStep = { audience?: 'all' | 'custom' | string; orgUnitIds?: string[]; roleIds?: string[]; rankIds?: string[]; shiftIds?: string[] };
const audienceChosen = (v: AudienceStep) =>
  v.audience === 'all' || [v.orgUnitIds, v.roleIds, v.rankIds, v.shiftIds].some((a) => (a?.length ?? 0) > 0);

export type ReadingAudience = { all: true } | { org_unit_ids: string[]; role_ids: string[]; rank_ids: string[]; shift_ids: string[] };

/** The audience object `app.assign_reading` takes. */
export function audienceFromStep(v: AudienceStep): ReadingAudience {
  if (v.audience === 'all') return { all: true };
  return { org_unit_ids: v.orgUnitIds ?? [], role_ids: v.roleIds ?? [], rank_ids: v.rankIds ?? [], shift_ids: v.shiftIds ?? [] };
}

const readingAudienceSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object({ org_unit_ids: ids, role_ids: ids, rank_ids: ids, shift_ids: ids }),
]);

// Document library policy --------------------------------------------------------------------

export const DOC_NUMBER_SEPARATORS = ['.', '-'] as const;

export const docNumberingStepSchema = z
  .object({
    prefix: z.string().trim().max(12, 'Keep the prefix to 12 characters').default(''),
    separator: z.enum(DOC_NUMBER_SEPARATORS).default('.'),
    series: z
      .array(z.object({
        code: z.string().trim().min(1, 'Enter a code').max(8, 'Keep the code to 8 characters').regex(/^[A-Za-z0-9]+$/, 'Use letters and digits'),
        label: z.string().trim().min(1, 'Enter a name').max(80),
      }))
      .max(50, 'Use at most 50 series')
      .default([]),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.series.forEach((s, i) => {
      if (seen.has(s.code)) ctx.addIssue({ code: 'custom', path: ['series', i, 'code'], message: `Two series use code ${s.code}` });
      seen.add(s.code);
    });
  });
export type DocNumbering = z.infer<typeof docNumberingStepSchema>;

const statementSchema = z.string().trim().min(10, 'Write at least 10 characters').max(500, 'Keep it under 500 characters');

/** Who must read new SOGs by default, how long they have, and when they are reminded. */
export const docAckStepSchema = z
  .object({
    ...audienceFields,
    dueDays: intIn(1, 365, 'Use 1 to 365 days'),
    requireTypedName: z.boolean().default(false),
    statement: statementSchema,
    remindBeforeDays: intIn(0, 60, 'Use 0 to 60 days'),
    overdueEveryDays: intIn(1, 60, 'Use 1 to 60 days'),
  })
  .refine(audienceChosen, { path: ['audience'], message: 'Choose who must read new documents' });

export const documentPolicySchema = z.object({
  numbering: docNumberingStepSchema,
  ack: z.object({
    audience: readingAudienceSchema,
    dueDays: z.number().int().min(1).max(365),
    requireTypedName: z.boolean(),
    statement: statementSchema,
    remindBeforeDays: z.number().int().min(0).max(60),
    overdueEveryDays: z.number().int().min(1).max(60),
  }),
});
export type DocumentPolicy = z.infer<typeof documentPolicySchema>;

export const DEFAULT_DOCUMENT_POLICY: DocumentPolicy = {
  numbering: { prefix: '', separator: '.', series: [] },
  ack: { audience: { all: true }, dueDays: 14, requireTypedName: false, statement: 'I have read and understand this document.', remindBeforeDays: 7, overdueEveryDays: 7 },
};

/** "SOG 3.4" from prefix SOG, series 3, item 4. */
export function formatDocNumber(n: Pick<DocNumbering, 'prefix' | 'separator'>, series: string, item: string): string {
  const core = `${series}${n.separator}${item}`;
  return n.prefix ? `${n.prefix} ${core}` : core;
}

/** The next free number in a series, given the numbers already used. */
export function nextDocNumber(n: Pick<DocNumbering, 'prefix' | 'separator'>, series: string, used: readonly string[]): string {
  const head = formatDocNumber(n, series, '');
  let max = 0;
  for (const u of used) {
    if (!u.startsWith(head)) continue;
    const rest = Number(u.slice(head.length));
    if (Number.isInteger(rest) && rest > max) max = rest;
  }
  return formatDocNumber(n, series, String(max + 1));
}

// Publish a document --------------------------------------------------------------------------

export const publishUploadStepSchema = z.object({
  attachmentId: z.uuid('Upload the file first'),
  fileName: z.string().max(300).default(''),
});

export const publishMetaStepSchema = z
  .object({
    mode: z.enum(['new', 'existing']).default('new'),
    documentId: z.string().default(''),
    folderId: z.string().default(''),
    kind: z.enum(DOCUMENT_KINDS).default('sog'),
    title: z.string().trim().max(200, 'Keep the title under 200 characters').default(''),
    number: z.string().trim().max(40, 'Keep the number under 40 characters').default(''),
    requiresAck: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    const uuid = z.uuid();
    if (v.mode === 'existing') {
      if (!uuid.safeParse(v.documentId).success) ctx.addIssue({ code: 'custom', path: ['documentId'], message: 'Choose the document this is a new version of' });
      return;
    }
    if (!uuid.safeParse(v.folderId).success) ctx.addIssue({ code: 'custom', path: ['folderId'], message: 'Choose a folder' });
    if (!v.title) ctx.addIssue({ code: 'custom', path: ['title'], message: 'Enter a title' });
  });

export const publishVersionStepSchema = z.object({
  label: z.string().trim().min(1, 'Enter a version label, for example 1.0').max(40, 'Keep the label under 40 characters'),
  changeNote: blank(500, 'Keep the note under 500 characters'),
  effectiveFrom: blankDate,
  major: z.boolean().default(false),
  backdateReason: blank(300),
});

export const publishAudienceStepSchema = z
  .object({
    assign: z.boolean().default(false),
    ...audienceFields,
    dueOn: blankDate,
    statement: blank(500, 'Keep it under 500 characters'),
    requireTypedName: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (!v.assign) return;
    if (!audienceChosen(v)) ctx.addIssue({ code: 'custom', path: ['audience'], message: 'Choose who must read it' });
    if (v.statement !== null && v.statement.length < 5) ctx.addIssue({ code: 'custom', path: ['statement'], message: 'Use at least 5 characters' });
  });

// New form ------------------------------------------------------------------------------------

export const formPurposeStepSchema = z.object({
  label: z.string().trim().min(1, 'Enter a form name').max(200),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores'),
  description: blank(1000),
});

export const formSignatureStepSchema = z
  .object({
    requiresSignature: z.boolean().default(false),
    signatureStatement: blank(500),
    approval: z.enum(['none', 'officer']).default('none'),
  })
  .refine((v) => !v.requiresSignature || (v.signatureStatement ?? '').length >= 10, {
    path: ['signatureStatement'],
    message: 'Write the statement the signer agrees to (at least 10 characters)',
  });

// Custody policy ------------------------------------------------------------------------------

export const CUSTODY_COUNT_FREQUENCIES = ['shift_change', 'daily', 'weekly', 'monthly', 'none'] as const;
export const CUSTODY_COUNT_FREQUENCY_LABEL: Record<(typeof CUSTODY_COUNT_FREQUENCIES)[number], string> = {
  shift_change: 'At every shift change',
  daily: 'Once a day',
  weekly: 'Once a week',
  monthly: 'Once a month',
  none: 'No set schedule',
};

export const custodyCountsStepSchema = z.object({
  frequency: z.enum(CUSTODY_COUNT_FREQUENCIES, 'Choose how often'),
  locationKinds: z.array(z.enum(CS_LOCATION_KINDS)).default([]),
});
export const custodyWitnessStepSchema = z.object({
  administer: z.boolean().default(false),
  transferToMember: z.boolean().default(true),
});
export const custodySealsStepSchema = z.object({
  drugBoxesSealed: z.boolean().default(true),
  checkSealOnCount: z.boolean().default(true),
});
export const custodyPolicySchema = z.object({
  counts: custodyCountsStepSchema,
  witness: custodyWitnessStepSchema,
  seals: custodySealsStepSchema,
});
export type CustodyPolicy = z.infer<typeof custodyPolicySchema>;

// New role ------------------------------------------------------------------------------------

export const roleBasicsStepSchema = z.object({
  label: labelSchema,
  key: keySchema.optional().or(z.literal('')).transform((v) => v || null),
});
export const rolePermissionsStepSchema = z.object({
  permissions: z.array(z.string().refine(isPermission, 'Unknown permission')).min(1, 'Choose at least one thing this role can do'),
});

// Form builder rows ---------------------------------------------------------------------------

/** One field as the new-form wizard holds it: options as text, one per line ("value|Label" or just "Label"). */
export type FormRow = { key?: string; label: string; type: FormFieldType; required: boolean; options: string };
/** Conditional logic per field key: show it only when an earlier field equals a value. */
export type FormLogic = Record<string, { field: string; equals: string }>;

export function formOptionsFromText(text: string): { value: string; label: string }[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [a, b] = l.includes('|') ? l.split('|', 2) : [keyFromLabel(l) || l, l];
    return { value: (a ?? '').trim(), label: (b ?? a ?? '').trim() };
  });
}

/** Wizard rows plus logic → the field list `app.save_form_definition` takes (validate with formFieldsSchema). */
export function formRowsToFields(rows: readonly FormRow[], logic: FormLogic = {}): FormField[] {
  const out: FormField[] = rows.map((r) => {
    const f: FormField = { key: r.key || keyFromLabel(r.label), label: r.label.trim(), type: r.type, required: r.required };
    if (r.type === 'select' || r.type === 'multi_select') f.options = formOptionsFromText(r.options);
    return f;
  });
  for (const f of out) {
    const rule = logic[f.key];
    if (!rule?.field) continue;
    const ctl = out.find((x) => x.key === rule.field);
    const raw = rule.equals.trim();
    f.show_if = {
      field: rule.field,
      equals: ctl?.type === 'boolean' ? raw === 'true' : ctl?.type === 'number' || ctl?.type === 'integer' ? Number(raw) : raw,
    };
  }
  return out;
}
