import { z } from 'zod';
import { keySchema, optionalUuid } from './common';

/** Contents lines (cabinet or kit type): item and PAR, as the builder sends them (JSON). */
export const contentsLineSchema = z.object({
  item: z.uuid('Choose an item'),
  par: z.coerce.number('Enter a PAR').gt(0, 'PAR must be above zero').max(100_000, 'That PAR is too large'),
});
export type ContentsLine = z.infer<typeof contentsLineSchema>;

const contentsJson = z.string().transform((v, ctx) => {
  let raw: unknown;
  try {
    raw = JSON.parse(v || '[]');
  } catch {
    ctx.addIssue({ code: 'custom', message: 'The contents could not be read' });
    return z.NEVER;
  }
  const parsed = z.array(contentsLineSchema).max(500, 'At most 500 items').safeParse(raw);
  if (!parsed.success) {
    ctx.addIssue({ code: 'custom', message: parsed.error.issues[0]?.message ?? 'Check the contents' });
    return z.NEVER;
  }
  if (new Set(parsed.data.map((l) => l.item)).size !== parsed.data.length) {
    ctx.addIssue({ code: 'custom', message: 'An item is listed twice' });
    return z.NEVER;
  }
  return parsed.data;
});

const name = z.string().trim().min(1, 'Enter a name').max(120);
const short = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);
const optionalInt = z
  .union([z.literal(''), z.coerce.number().int()])
  .optional()
  .transform((v) => (v === '' || v === undefined ? null : v));

export const cabinetTypeSchema = z.object({
  id: optionalUuid,
  label: name,
  key: keySchema.optional().or(z.literal('')),
  items: contentsJson,
});

export const kitTypeSchema = z.object({
  id: optionalUuid,
  label: name,
  key: keySchema.optional().or(z.literal('')),
  trackId: z.boolean(),
  requireSeal: z.boolean(),
  inspect: z.boolean(),
  items: contentsJson,
});

export const unitTypeCabinetsSchema = z.object({
  assetTypeId: z.uuid('Choose a unit type'),
  cabinetIds: z.array(z.uuid()).max(100),
});

export const kitSchema = z
  .object({
    kitTypeId: z.uuid('Choose a kit type'),
    identifier: short(80),
    assetId: optionalUuid,
    memberId: optionalUuid,
    seal: short(80),
  })
  .refine((v) => !(v.assetId && v.memberId), { path: ['memberId'], message: 'Assign the kit to a unit or a person, not both' });

export const assignKitSchema = z
  .object({ assetId: optionalUuid, memberId: optionalUuid, note: short(200) })
  .refine((v) => !(v.assetId && v.memberId), { path: ['memberId'], message: 'Assign the kit to a unit or a person, not both' });

export type CountLine = { item: string; on_hand: number; expires_on?: string; lot?: string };

/**
 * Reads a count form (cabinet check or kit inspection): per expected item `onHand.<id>`,
 * `expires.<id>` and `lot.<id>`. Field errors are keyed like the inputs.
 */
export function countLinesFromForm(
  itemIds: string[],
  form: FormData,
): { ok: true; lines: CountLine[] } | { ok: false; fieldErrors: Record<string, string> } {
  const lines: CountLine[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const id of itemIds) {
    const raw = String(form.get(`onHand.${id}`) ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0) {
      fieldErrors[`onHand.${id}`] = 'Enter how many are on hand (0 or more)';
      continue;
    }
    const expires = String(form.get(`expires.${id}`) ?? '').trim();
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) fieldErrors[`expires.${id}`] = 'Use YYYY-MM-DD';
    const lot = String(form.get(`lot.${id}`) ?? '').trim();
    if (lot.length > 80) fieldErrors[`lot.${id}`] = 'Keep the lot number under 80 characters';
    lines.push({ item: id, on_hand: n, ...(expires ? { expires_on: expires } : {}), ...(lot ? { lot } : {}) });
  }
  return Object.keys(fieldErrors).length ? { ok: false, fieldErrors } : { ok: true, lines };
}

export const CHECK_FREQUENCIES = ['daily', 'weekly', 'on_demand'] as const;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const SCHEDULE_STATUSES = ['in_service', 'out_of_service', 'reserve', 'maintenance'] as const;

export const checklistScheduleSchema = z
  .object({
    templateKey: keySchema,
    assetTypeId: z.uuid('Choose a unit type'),
    frequency: z.enum(CHECK_FREQUENCIES, 'Choose how often'),
    weekday: optionalInt,
    statuses: z.array(z.enum(SCHEDULE_STATUSES)).default(['in_service']),
  })
  .superRefine((v, ctx) => {
    if (v.frequency === 'weekly' && (v.weekday === null || v.weekday < 0 || v.weekday > 6)) {
      ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'Choose the day of the week' });
    }
  })
  .transform((v) => ({
    ...v,
    weekday: v.frequency === 'weekly' ? v.weekday : null,
    statuses: v.statuses.length ? v.statuses : (['in_service'] as (typeof SCHEDULE_STATUSES)[number][]),
  }));

export const maintenanceTypeSchema = z.object({ id: optionalUuid, label: name, key: keySchema.optional().or(z.literal('')) });

export const maintenanceScheduleSchema = z
  .object({
    assetTypeId: z.uuid('Choose an asset type'),
    maintenanceTypeId: z.uuid('Choose a maintenance type'),
    kind: z.enum(['interval', 'annual'], 'Choose how it repeats'),
    intervalDays: optionalInt,
    month: optionalInt,
    day: optionalInt,
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'interval' && (v.intervalDays === null || v.intervalDays < 1 || v.intervalDays > 3660)) {
      ctx.addIssue({ code: 'custom', path: ['intervalDays'], message: 'Enter every how many days (1 to 3660)' });
    }
    if (v.kind === 'annual') {
      if (v.month === null || v.month < 1 || v.month > 12) ctx.addIssue({ code: 'custom', path: ['month'], message: 'Choose the month' });
      else if (v.day === null || v.day < 1 || v.day > new Date(Date.UTC(2001, v.month, 0)).getUTCDate()) {
        ctx.addIssue({ code: 'custom', path: ['day'], message: 'That date does not exist every year' });
      }
    }
  });

export const recordMaintenanceSchema = z.object({
  maintenanceTypeId: z.uuid('Choose what was done'),
  performedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  note: short(500),
});

export const closeSupplyRequestSchema = z
  .object({ status: z.enum(['filled', 'cancelled'], 'Choose filled or cancelled'), note: short(500) })
  .refine((v) => v.status !== 'cancelled' || (v.note?.length ?? 0) >= 5, { path: ['note'], message: 'Explain why (at least 5 characters)' });
