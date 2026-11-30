import { z } from 'zod';
import { labelSchema, optionalUuid, timezoneSchema } from './common';
import { memberSchema } from './people';
import { MODULE_KEYS, TERMINOLOGY_KEYS } from './tenant-settings';
import { tradeRulesSchema, type TradeRules } from './trade-rules';

/**
 * Step schemas for the guided wizards (apps/web/src/components/wizard). Each validates one step's
 * answers as the browser holds them (strings from inputs, "" for "none"). The server re-validates
 * the whole submission with the combined schema before it writes anything.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const blankDate = z.union([isoDate, z.literal(''), z.null()]).optional().transform((v) => v || null);

// Add member -------------------------------------------------------------------------------

/** Who the member is. Same rules as the member form. */
export const memberIdentityStepSchema = memberSchema.omit({ rankId: true });

/** Rank, and where and on which shift (platoon) they work. A station needs a start date. */
export const memberPlacementStepSchema = z
  .object({
    rankId: optionalUuid,
    orgUnitId: optionalUuid,
    shiftId: optionalUuid,
    effectiveFrom: blankDate,
  })
  .superRefine((v, ctx) => {
    if (v.orgUnitId && !v.effectiveFrom) ctx.addIssue({ code: 'custom', path: ['effectiveFrom'], message: 'Choose the date the assignment starts' });
    if (v.shiftId && !v.orgUnitId) ctx.addIssue({ code: 'custom', path: ['orgUnitId'], message: 'Choose a station for this shift' });
  });

/** Roles to grant, for the whole department or only the member's station (and below). */
export const memberRolesStepSchema = z
  .object({
    roleIds: z.array(z.uuid()).max(20, 'Choose at most 20 roles').default([]),
    scope: z.enum(['department', 'station']).default('department'),
  });

export const memberCredentialRowSchema = z.object({
  typeId: z.uuid('Choose a credential type'),
  number: z.string().trim().max(60).optional().transform((v) => v || null),
  issuedOn: isoDate,
});

/** Credentials the member already holds; the expiry is always calculated from the type. */
export const memberCredentialsStepSchema = z.object({
  credentials: z.array(memberCredentialRowSchema).max(30, 'Add at most 30 credentials').default([]),
});

export const memberInviteStepSchema = z.object({
  sendInvite: z.boolean().default(false),
});

/** The whole add-member submission, as the server receives it. */
export const addMemberWizardSchema = z
  .object({
    identity: memberIdentityStepSchema,
    placement: memberPlacementStepSchema,
    roles: memberRolesStepSchema.default({ roleIds: [], scope: 'department' }),
    credentials: memberCredentialsStepSchema.default({ credentials: [] }),
    custom: z.record(z.string(), z.unknown()).default({}),
    invite: memberInviteStepSchema.default({ sendInvite: false }),
  })
  .superRefine((v, ctx) => {
    if (v.roles.scope === 'station' && v.roles.roleIds.length > 0 && !v.placement.orgUnitId)
      ctx.addIssue({ code: 'custom', path: ['roles', 'scope'], message: 'Choose a station first, or grant the roles department-wide' });
    if (v.invite.sendInvite && !v.identity.email)
      ctx.addIssue({ code: 'custom', path: ['invite', 'sendInvite'], message: 'Add an email address to send an invitation' });
  });
export type AddMemberWizardInput = z.infer<typeof addMemberWizardSchema>;

// Department setup -------------------------------------------------------------------------

/** Department name, time zone and the words the department uses. */
export const departmentBasicsStepSchema = z.object({
  name: labelSchema,
  timezone: timezoneSchema,
  terminology: z
    .partialRecord(z.enum(TERMINOLOGY_KEYS), z.string().trim().max(40))
    .default({}),
});

/** Modules to turn on ('admin' is always on). */
export const departmentModulesStepSchema = z.object({
  modules: z.array(z.enum(MODULE_KEYS)).default([]),
});

// Leave setup -------------------------------------------------------------------------------
// The leave setup steps embed the existing leave forms (they save as you go), so each step only
// checks that its section has what the next step needs. Counts come from the page's context.

const needs = (ok: boolean, message: string) =>
  z.looseObject({}).superRefine((_v, ctx) => {
    if (!ok) ctx.addIssue({ code: 'custom', path: [], message });
  });

/** Banks step: at least one active leave bank. */
export const leaveSetupBanksStepSchema = (activeBanks: number) => needs(activeBanks > 0, 'Add at least one leave bank');

/** Leave types step: at least one active leave type. */
export const leaveSetupTypesStepSchema = (activeTypes: number) => needs(activeTypes > 0, 'Add at least one leave type');

/** Policies step: every active bank has a saved draft or an approved accrual policy. */
export const leaveSetupPoliciesStepSchema = (banksWithoutPolicy: string[]) =>
  needs(banksWithoutPolicy.length === 0, `Save a policy for: ${banksWithoutPolicy.join(', ')}`);
// Trade rules -------------------------------------------------------------------------------
// Each step holds a switch plus the numbers as typed; the numbers are required only when the rule is on.

/** A number typed into an input: "" means none. NaN when it is not a number (reported by needNumber). */
const typedNumber = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? null : Number(String(v).trim())));

function needNumber(
  ctx: z.RefinementCtx,
  path: string,
  v: number | null,
  o: { min: number; max: number; int?: boolean; above?: boolean; label: string },
) {
  if (v === null || Number.isNaN(v)) {
    ctx.addIssue({ code: 'custom', path: [path], message: `Enter ${o.label}` });
    return;
  }
  if (o.int && !Number.isInteger(v)) {
    ctx.addIssue({ code: 'custom', path: [path], message: 'Use a whole number' });
    return;
  }
  if ((o.above ? v <= o.min : v < o.min) || v > o.max) {
    ctx.addIssue({ code: 'custom', path: [path], message: o.above ? `Use a number above ${o.min}, up to ${o.max}` : `Use a number from ${o.min} to ${o.max}` });
  }
}

export const tradeEligibilityStepSchema = z
  .object({ on: z.boolean().default(false), bankIds: z.array(z.string()).max(20).default([]), minHours: typedNumber })
  .superRefine((v, ctx) => {
    if (!v.on) return;
    if (v.bankIds.length === 0) ctx.addIssue({ code: 'custom', path: ['bankIds'], message: 'Choose at least one leave bank' });
    needNumber(ctx, 'minHours', v.minHours, { min: 0, max: 10000, label: 'the minimum balance in hours' });
  });

export const tradePaybackStepSchema = z
  .object({ on: z.boolean().default(false), maxDays: typedNumber })
  .superRefine((v, ctx) => {
    if (v.on) needNumber(ctx, 'maxDays', v.maxDays, { min: 0, max: 3650, int: true, label: 'the number of days' });
  });

export const tradeHoursStepSchema = z
  .object({ capOn: z.boolean().default(false), maxHours: typedNumber, vehicleOn: z.boolean().default(false), vehicleHours: typedNumber })
  .superRefine((v, ctx) => {
    if (v.capOn) needNumber(ctx, 'maxHours', v.maxHours, { min: 0, above: true, max: 336, label: 'the most hours in a row' });
    if (v.vehicleOn) needNumber(ctx, 'vehicleHours', v.vehicleHours, { min: 0, above: true, max: 336, label: 'the hours after which members must not drive' });
    if (v.capOn && v.vehicleOn && v.maxHours !== null && v.vehicleHours !== null && v.vehicleHours > v.maxHours)
      ctx.addIssue({ code: 'custom', path: ['vehicleHours'], message: 'The vehicle warning must come at or before the hours limit' });
  });

export const tradeSameDayStepSchema = z
  .object({ on: z.boolean().default(false), withinHours: typedNumber, max: typedNumber, months: typedNumber, notify: z.boolean().default(true) })
  .superRefine((v, ctx) => {
    if (!v.on) return;
    needNumber(ctx, 'withinHours', v.withinHours, { min: 1, max: 168, int: true, label: 'how many hours before the shift counts as same-day' });
    needNumber(ctx, 'max', v.max, { min: 0, max: 100, int: true, label: 'how many same-day trades are allowed' });
    needNumber(ctx, 'months', v.months, { min: 1, max: 60, int: true, label: 'the number of months' });
  });

export const tradeScheduleStepSchema = z.object({ regularOnly: z.boolean().default(false) });

export const tradeNoShowStepSchema = z
  .object({
    bankId: z.string().default(''),
    charge: z.enum(['absent_for', 'no_show']).default('absent_for'),
    barOn: z.boolean().default(false),
    barCount: typedNumber,
    windowMonths: typedNumber,
    barMonths: typedNumber,
  })
  .superRefine((v, ctx) => {
    if (v.bankId && !z.uuid().safeParse(v.bankId).success) ctx.addIssue({ code: 'custom', path: ['bankId'], message: 'Choose a leave bank' });
    if (!v.barOn) return;
    needNumber(ctx, 'barCount', v.barCount, { min: 1, max: 100, int: true, label: 'the number of no-shows' });
    needNumber(ctx, 'windowMonths', v.windowMonths, { min: 1, max: 120, int: true, label: 'the number of months they are counted over' });
    needNumber(ctx, 'barMonths', v.barMonths, { min: 1, max: 120, int: true, label: 'how many months the bar lasts' });
  });

export const tradeOvertimeStepSchema = z.object({ countsTowardOvertime: z.boolean().default(false) });

/** The trade rules wizard's answers, keyed by step (as the browser holds them). */
export type TradeRulesWizardData = {
  eligibility: { on: boolean; bankIds: string[]; minHours: string };
  payback: { on: boolean; maxDays: string };
  hours: { capOn: boolean; maxHours: string; vehicleOn: boolean; vehicleHours: string };
  same_day: { on: boolean; withinHours: string; max: string; months: string; notify: boolean };
  schedule: { regularOnly: boolean };
  no_show: { bankId: string; charge: 'absent_for' | 'no_show'; barOn: boolean; barCount: string; windowMonths: string; barMonths: string };
  overtime: { countsTowardOvertime: boolean };
};

const typed = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));

/** Wizard answers from a saved document (the wizard's starting answers). */
export function tradeRulesToWizard(r: TradeRules): TradeRulesWizardData {
  return {
    eligibility: { on: r.eligibility !== null, bankIds: r.eligibility?.bankIds ?? [], minHours: typed(r.eligibility?.minHours) },
    payback: { on: r.paybackMaxDays !== null, maxDays: typed(r.paybackMaxDays) },
    hours: {
      capOn: r.maxContinuousHours !== null, maxHours: typed(r.maxContinuousHours),
      vehicleOn: r.vehicleWarningHours !== null, vehicleHours: typed(r.vehicleWarningHours),
    },
    same_day: {
      on: r.unforeseen !== null, withinHours: typed(r.unforeseen?.withinHours), max: typed(r.unforeseen?.max),
      months: typed(r.unforeseen?.months), notify: r.unforeseen?.notifyDutyOfficer ?? true,
    },
    schedule: { regularOnly: r.regularScheduleOnly },
    no_show: {
      bankId: r.noShow.bankId ?? '', charge: r.noShow.charge, barOn: r.noShow.bar !== null,
      barCount: typed(r.noShow.bar?.count), windowMonths: typed(r.noShow.bar?.windowMonths), barMonths: typed(r.noShow.bar?.barMonths),
    },
    overtime: { countsTowardOvertime: r.tradeHoursCountTowardOvertime },
  };
}

/**
 * The rules document from the wizard's answers. Throws a ZodError when a step is invalid; the numbers of a
 * switched-off rule are ignored.
 */
export function tradeRulesFromWizard(data: Partial<Record<keyof TradeRulesWizardData, unknown>>): TradeRules {
  const e = tradeEligibilityStepSchema.parse(data.eligibility ?? {});
  const p = tradePaybackStepSchema.parse(data.payback ?? {});
  const h = tradeHoursStepSchema.parse(data.hours ?? {});
  const u = tradeSameDayStepSchema.parse(data.same_day ?? {});
  const sc = tradeScheduleStepSchema.parse(data.schedule ?? {});
  const n = tradeNoShowStepSchema.parse(data.no_show ?? {});
  const o = tradeOvertimeStepSchema.parse(data.overtime ?? {});
  return tradeRulesSchema.parse({
    eligibility: e.on ? { bankIds: e.bankIds, minHours: e.minHours } : null,
    paybackMaxDays: p.on ? p.maxDays : null,
    maxContinuousHours: h.capOn ? h.maxHours : null,
    vehicleWarningHours: h.vehicleOn ? h.vehicleHours : null,
    unforeseen: u.on ? { withinHours: u.withinHours, max: u.max, months: u.months, notifyDutyOfficer: u.notify } : null,
    regularScheduleOnly: sc.regularOnly,
    noShow: {
      bankId: n.bankId || null,
      charge: n.charge,
      bar: n.barOn ? { count: n.barCount, windowMonths: n.windowMonths, barMonths: n.barMonths } : null,
    },
    tradeHoursCountTowardOvertime: o.countsTowardOvertime,
  });
}
// Holiday and pay-rules wizards (pay extensions).
export * from './pay-wizards';
