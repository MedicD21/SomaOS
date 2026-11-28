import { z } from 'zod';
import { keySchema, labelSchema } from './common';
import { LEAVE_OVERTIME_MODES, PAY_WORK_TYPES } from './pay';

/**
 * Step schemas for the holiday and pay-rules wizards (re-exported from wizards.ts). Values arrive as the
 * browser holds them: strings, "" for none, booleans for checkboxes, arrays of row objects for lists.
 * Nothing here is department-specific: every number is the department's own answer.
 */

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const str = z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined ? '' : String(v).trim()));

/** A number typed into a box; blank fails with `requiredMsg`. */
const num = (min: number, max: number, msg: string) =>
  str.pipe(z.string().min(1, 'Required').refine((v) => Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max, msg));
/** A number typed into a box; blank is allowed (means "none"). */
const optNum = (min: number, max: number, msg: string) =>
  str.pipe(z.string().refine((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max), msg));
const optKey = str.pipe(z.string().refine((v) => v === '' || KEY.test(v), 'Use lowercase letters, numbers and _'));
const code = str.pipe(z.string().min(1, 'Required').max(40, 'Use at most 40 characters'));
const optCode = str.pipe(z.string().max(40, 'Use at most 40 characters'));

// Holidays ----------------------------------------------------------------------------------------

export const HOLIDAY_RULE_KINDS = ['fixed', 'nth_weekday', 'explicit'] as const;
export const HOLIDAY_OBSERVED = ['none', 'nearest_weekday', 'next_weekday', 'previous_weekday'] as const;

/** Name, optional key and hours credited. */
export const holidayNameStepSchema = z.object({
  label: labelSchema,
  key: z.union([keySchema, z.literal('')]).optional(),
  hours: num(0.25, 48, 'Enter hours between 0.25 and 48'),
});

/** How the date is worked out each year. */
export const holidayDateStepSchema = z
  .object({ kind: z.enum(HOLIDAY_RULE_KINDS, 'Choose how the date is set'), month: str, day: str, weekday: str, nth: str, date: str })
  .superRefine((v, ctx) => {
    const n = (s: string) => Number(s);
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.kind !== 'explicit' && !(Number.isInteger(n(v.month)) && n(v.month) >= 1 && n(v.month) <= 12)) bad('month', 'Choose a month');
    if (v.kind === 'fixed') {
      const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][n(v.month) - 1] ?? 31;
      if (!(Number.isInteger(n(v.day)) && n(v.day) >= 1 && n(v.day) <= days)) bad('day', `Enter a day from 1 to ${days}`);
    }
    if (v.kind === 'nth_weekday') {
      if (!(Number.isInteger(n(v.weekday)) && n(v.weekday) >= 1 && n(v.weekday) <= 7)) bad('weekday', 'Choose a weekday');
      if (![-1, 1, 2, 3, 4, 5].includes(n(v.nth))) bad('nth', 'Choose which one');
    }
    if (v.kind === 'explicit' && (!isoDate.test(v.date) || Number.isNaN(Date.parse(`${v.date}T00:00:00Z`)) || new Date(`${v.date}T00:00:00Z`).toISOString().slice(0, 10) !== v.date)) {
      bad('date', 'Use YYYY-MM-DD');
    }
  });

/** Where a weekend date is observed. */
export const holidayObservedStepSchema = z.object({ observed: z.enum(HOLIDAY_OBSERVED, 'Choose how weekends are handled') });

/** The rule document stored in holidays.rule, built from the date step. */
export function holidayRuleFromStep(v: z.infer<typeof holidayDateStepSchema>): Record<string, unknown> {
  if (v.kind === 'fixed') return { kind: 'fixed', month: Number(v.month), day: Number(v.day) };
  if (v.kind === 'nth_weekday') return { kind: 'nth_weekday', month: Number(v.month), weekday: Number(v.weekday), nth: Number(v.nth) };
  return { kind: 'explicit', date: v.date };
}

// Pay rules wizard -------------------------------------------------------------------------------

export const payGroupStepSchema = z.object({ groupKey: str.pipe(z.string().regex(KEY, 'Choose a group')) });

export const payPeriodsStepSchema = z
  .object({
    payKind: z.enum(['monthly', 'fixed_days'], 'Choose how pay periods are cut'),
    payDays: str,
    payAnchor: str,
    wpDays: num(1, 366, 'Enter 1 to 366 days'),
    wpAnchor: str.pipe(z.string().regex(isoDate, 'Use YYYY-MM-DD')),
    threshold: num(0.5, 10_000, 'Enter the hours before overtime starts'),
    otMultiplier: num(1, 5, 'Enter a multiplier from 1 to 5'),
    otCode: code,
    combination: z.enum(['highest', 'stack'], 'Choose how overtime combines'),
  })
  .superRefine((v, ctx) => {
    if (v.payKind !== 'fixed_days') return;
    const d = Number(v.payDays);
    if (!(Number.isInteger(d) && d >= 1 && d <= 366)) ctx.addIssue({ code: 'custom', path: ['payDays'], message: 'Enter 1 to 366 days' });
    if (!isoDate.test(v.payAnchor)) ctx.addIssue({ code: 'custom', path: ['payAnchor'], message: 'Use YYYY-MM-DD' });
  });

export const payShiftTypesStepSchema = z.object(
  Object.fromEntries(PAY_WORK_TYPES.flatMap((t) => [[`${t}Code`, code], [`${t}Multiplier`, num(0, 5, 'Enter a multiplier from 0 to 5')]])) as Record<string, typeof code>,
);

export const payCompStepSchema = z
  .object({
    mode: z.enum(['never', 'always', 'member_choice'], 'Choose when comp time is used'),
    multiplier: num(1, 5, 'Enter a multiplier from 1 to 5'),
    bankKey: optKey,
    useMultiplier: optNum(0, 5, 'Enter a multiplier from 0 to 5'),
    useByDays: optNum(1, 3650, 'Enter 1 to 3650 days'),
    cap: optNum(0, 10_000, 'Enter 0 or more hours'),
    payoutCode: optCode,
  })
  .superRefine((v, ctx) => {
    if (v.mode !== 'never' && !v.bankKey) ctx.addIssue({ code: 'custom', path: ['bankKey'], message: 'Choose the leave bank comp time is credited to' });
    if (v.useByDays !== '' && !Number.isInteger(Number(v.useByDays))) ctx.addIssue({ code: 'custom', path: ['useByDays'], message: 'Enter whole days' });
  });

const leaveRow = z.object({ leaveKey: str.pipe(z.string().regex(KEY, 'Choose a leave type')), mode: z.enum(LEAVE_OVERTIME_MODES), overtimePortionCode: optCode });
export const payLeaveOvertimeStepSchema = z.object({ rows: z.array(leaveRow).max(50).default([]) }).superRefine((v, ctx) => {
  const seen = new Set<string>();
  v.rows.forEach((r, i) => {
    if (seen.has(r.leaveKey)) ctx.addIssue({ code: 'custom', path: ['rows', i, 'leaveKey'], message: 'That leave type is listed twice' });
    seen.add(r.leaveKey);
  });
});

const csv = str.transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean));
const adderRow = z.object({
  label: labelSchema,
  code,
  amountPerHour: num(0.01, 1000, 'Enter dollars per hour above 0'),
  workTypes: csv.pipe(z.array(z.enum(PAY_WORK_TYPES, 'Use shift types such as regular, acting, training'))),
  minConsecutiveHours: optNum(0, 96, 'Enter 0 to 96 hours'),
  ranks: csv.pipe(z.array(z.string().regex(KEY, 'Use rank keys'))),
  roles: csv.pipe(z.array(z.string().regex(KEY, 'Use role keys'))),
  includeInOvertimeRate: z.boolean().default(false),
});
export const payAddersStepSchema = z.object({ rows: z.array(adderRow).max(50).default([]) });

const supplementRow = z.object({
  label: labelSchema,
  code,
  credentialType: str.pipe(z.string().regex(KEY, 'Choose a credential type')),
  amountPerYear: num(0.01, 100_000, 'Enter dollars a year above 0'),
  installments: num(1, 366, 'Enter 1 to 366 installments').refine((v) => Number.isInteger(Number(v)), 'Enter a whole number'),
});
export const paySupplementsStepSchema = z.object({ rows: z.array(supplementRow).max(50).default([]) });

export const payHolidaysStepSchema = z
  .object({
    enabled: z.boolean().default(false),
    payCode: optCode,
    defaultElection: z.enum(['pay', 'comp']).default('pay'),
    compFactor: optNum(0, 5, 'Enter 0 to 5 comp hours per holiday hour'),
    windowKind: z.enum(['pay_period', 'days']).default('pay_period'),
    windowDays: optNum(0, 366, 'Enter 0 to 366 days'),
  })
  .superRefine((v, ctx) => {
    if (!v.enabled) return;
    if (!v.payCode) ctx.addIssue({ code: 'custom', path: ['payCode'], message: 'Required' });
    if (v.compFactor === '') ctx.addIssue({ code: 'custom', path: ['compFactor'], message: 'Required' });
    if (v.windowKind === 'days' && v.windowDays === '') ctx.addIssue({ code: 'custom', path: ['windowDays'], message: 'Required' });
  });

type Doc = Record<string, unknown>;
const keyFrom = (label: string, used: Set<string>): string => {
  let base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, 36) || 'item';
  if (!/^[a-z]/.test(base)) base = `x_${base}`;
  let k = base;
  for (let i = 2; used.has(k); i++) k = `${base}_${i}`;
  used.add(k);
  return k;
};
const optNumber = (v: string): number | null => (v === '' ? null : Number(v));

/**
 * The pay rules document the wizard saves: the group's current rules (`base`) with every wizard step
 * applied. Settings the wizard does not ask about (for example guaranteed callback hours) are kept.
 * The server validates the result with payRulesSchema before saving a draft.
 */
export function payRulesFromWizard(base: Doc, data: Record<string, Record<string, unknown>>): Doc {
  const doc: Doc = JSON.parse(JSON.stringify(base ?? {}));
  const p = data.periods ? payPeriodsStepSchema.parse(data.periods) : null;
  if (p) {
    doc.payPeriod = p.payKind === 'monthly' ? { kind: 'monthly' } : { kind: 'fixed_days', days: Number(p.payDays), anchor: p.payAnchor };
    doc.workPeriod = { days: Number(p.wpDays), anchor: p.wpAnchor, threshold: Number(p.threshold), multiplier: Number(p.otMultiplier), code: p.otCode };
    doc.overtimeCombination = p.combination;
  }
  const s = data.shiftTypes ? payShiftTypesStepSchema.parse(data.shiftTypes) : null;
  if (s) {
    const prev = (doc.assignments ?? {}) as Record<string, Doc>;
    doc.assignments = Object.fromEntries(PAY_WORK_TYPES.map((t) => [t, { ...(prev[t] ?? {}), code: s[`${t}Code`], multiplier: Number(s[`${t}Multiplier`]) }]));
  }
  const c = data.comp ? payCompStepSchema.parse(data.comp) : null;
  if (c) {
    const ct: Doc = { mode: c.mode, multiplier: Number(c.multiplier), bankKey: c.bankKey || null };
    if (c.useMultiplier !== '') ct.useMultiplier = Number(c.useMultiplier);
    ct.useByDays = optNumber(c.useByDays);
    ct.cap = optNumber(c.cap);
    ct.payoutCode = c.payoutCode || null;
    doc.compTime = ct;
  }
  const l = data.leaveOvertime ? payLeaveOvertimeStepSchema.parse(data.leaveOvertime) : null;
  if (l) {
    if (l.rows.length) doc.leaveOvertime = Object.fromEntries(l.rows.map((r) => [r.leaveKey, { mode: r.mode, overtimePortionCode: r.overtimePortionCode || null }]));
    else delete doc.leaveOvertime;
  }
  const a = data.adders ? payAddersStepSchema.parse(data.adders) : null;
  if (a) {
    const used = new Set<string>();
    if (a.rows.length) {
      doc.adders = a.rows.map((r) => ({
        key: keyFrom(r.label, used), label: r.label, code: r.code, amountPerHour: Number(r.amountPerHour),
        ...(r.workTypes.length ? { workTypes: r.workTypes } : {}),
        ...(r.minConsecutiveHours !== '' ? { minConsecutiveHours: Number(r.minConsecutiveHours) } : {}),
        ...(r.ranks.length ? { ranks: r.ranks } : {}),
        ...(r.roles.length ? { roles: r.roles } : {}),
        includeInOvertimeRate: r.includeInOvertimeRate,
      }));
    } else delete doc.adders;
  }
  const sp = data.supplements ? paySupplementsStepSchema.parse(data.supplements) : null;
  if (sp) {
    const used = new Set<string>();
    if (sp.rows.length) {
      doc.supplements = sp.rows.map((r) => ({
        key: keyFrom(r.label, used), label: r.label, code: r.code, credentialType: r.credentialType,
        amountPerYear: Number(r.amountPerYear), installments: Number(r.installments),
      }));
    } else delete doc.supplements;
  }
  const h = data.holidays ? payHolidaysStepSchema.parse(data.holidays) : null;
  if (h) {
    doc.holidays = h.enabled
      ? {
          payCode: h.payCode, defaultElection: h.defaultElection, compFactor: Number(h.compFactor),
          electionWindow: h.windowKind === 'days' ? { kind: 'days', days: Number(h.windowDays) } : { kind: 'pay_period' },
        }
      : null;
  }
  return doc;
}

/** Step answers that start the pay wizard from a group's current rules (strings, as the inputs hold them). */
export function payWizardDefaults(rules: Doc | null): Record<string, Record<string, unknown>> {
  const r = (rules ?? {}) as {
    payPeriod?: { kind?: string; days?: number; anchor?: string };
    workPeriod?: { days?: number; anchor?: string; threshold?: number; multiplier?: number; code?: string };
    overtimeCombination?: string;
    assignments?: Record<string, { code?: string; multiplier?: number }>;
    compTime?: { mode?: string; multiplier?: number; bankKey?: string | null; useMultiplier?: number; useByDays?: number | null; cap?: number | null; payoutCode?: string | null };
    leaveOvertime?: Record<string, { mode?: string; overtimePortionCode?: string | null }>;
    adders?: { label: string; code: string; amountPerHour: number; workTypes?: string[]; minConsecutiveHours?: number | null; ranks?: string[]; roles?: string[]; includeInOvertimeRate: boolean }[];
    supplements?: { label: string; code: string; credentialType: string; amountPerYear: number; installments: number }[];
    holidays?: { payCode: string; defaultElection: string; compFactor: number; electionWindow: { kind: string; days?: number } } | null;
  };
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return {
    periods: {
      payKind: r.payPeriod?.kind ?? 'fixed_days', payDays: s(r.payPeriod?.days), payAnchor: s(r.payPeriod?.anchor),
      wpDays: s(r.workPeriod?.days), wpAnchor: s(r.workPeriod?.anchor), threshold: s(r.workPeriod?.threshold),
      otMultiplier: s(r.workPeriod?.multiplier), otCode: s(r.workPeriod?.code), combination: r.overtimeCombination ?? 'highest',
    },
    shiftTypes: Object.fromEntries(PAY_WORK_TYPES.flatMap((t) => [[`${t}Code`, s(r.assignments?.[t]?.code)], [`${t}Multiplier`, s(r.assignments?.[t]?.multiplier ?? 1)]])),
    comp: {
      mode: r.compTime?.mode ?? 'never', multiplier: s(r.compTime?.multiplier ?? 1), bankKey: s(r.compTime?.bankKey),
      useMultiplier: s(r.compTime?.useMultiplier), useByDays: s(r.compTime?.useByDays), cap: s(r.compTime?.cap), payoutCode: s(r.compTime?.payoutCode),
    },
    leaveOvertime: { rows: Object.entries(r.leaveOvertime ?? {}).map(([k, v]) => ({ leaveKey: k, mode: v.mode ?? 'none', overtimePortionCode: s(v.overtimePortionCode) })) },
    adders: {
      rows: (r.adders ?? []).map((a) => ({
        label: a.label, code: a.code, amountPerHour: s(a.amountPerHour), workTypes: (a.workTypes ?? []).join(', '),
        minConsecutiveHours: s(a.minConsecutiveHours), ranks: (a.ranks ?? []).join(', '), roles: (a.roles ?? []).join(', '), includeInOvertimeRate: a.includeInOvertimeRate,
      })),
    },
    supplements: { rows: (r.supplements ?? []).map((x) => ({ label: x.label, code: x.code, credentialType: x.credentialType, amountPerYear: s(x.amountPerYear), installments: s(x.installments) })) },
    holidays: r.holidays
      ? { enabled: true, payCode: r.holidays.payCode, defaultElection: r.holidays.defaultElection, compFactor: s(r.holidays.compFactor), windowKind: r.holidays.electionWindow.kind, windowDays: s(r.holidays.electionWindow.days) }
      : { enabled: false, payCode: '', defaultElection: 'pay', compFactor: '1', windowKind: 'pay_period', windowDays: '' },
  };
}
