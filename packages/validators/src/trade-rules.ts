import { z } from 'zod';

/**
 * A department's shift trade rules: the document `app.save_trade_rules` stores and `app.trade_rules_doc`
 * returns. Every rule is optional (null or false = off). The database enforces them when a trade is
 * requested or accepted.
 */
export const tradeRulesSchema = z.object({
  /** A minimum combined balance across these leave banks, for each member in the trade. */
  eligibility: z
    .object({
      bankIds: z.array(z.uuid()).min(1, 'Choose at least one leave bank').max(20),
      minHours: z.number().min(0).max(10000),
    })
    .nullable(),
  /** The two shift dates may be at most this many days apart. */
  paybackMaxDays: z.number().int().min(0).max(3650).nullable(),
  /** Hours a member may work in a row, including the traded shift. */
  maxContinuousHours: z.number().gt(0).max(336).nullable(),
  /** After this many hours in a row a member must not drive (a warning, never a block). */
  vehicleWarningHours: z.number().gt(0).max(336).nullable(),
  /** Same-day ("unforeseen") trades: giving away a shift that starts within `withinHours`. */
  unforeseen: z
    .object({
      withinHours: z.number().int().min(1).max(168),
      max: z.number().int().min(0).max(100),
      months: z.number().int().min(1).max(60),
      notifyDutyOfficer: z.boolean(),
    })
    .nullable(),
  /** Only shifts on the normal schedule (type regular) can be traded, not overtime. */
  regularScheduleOnly: z.boolean(),
  noShow: z.object({
    /** Bank charged, unpaid, for the missed hours; null = no charge. */
    bankId: z.uuid().nullable(),
    /** absent_for = the member the shift was traded away from; no_show = the member who did not show. */
    charge: z.enum(['absent_for', 'no_show']),
    /** `count` no-shows within `windowMonths` bar the member from trading for `barMonths`. */
    bar: z
      .object({
        count: z.number().int().min(1).max(100),
        windowMonths: z.number().int().min(1).max(120),
        barMonths: z.number().int().min(1).max(120),
      })
      .nullable(),
  }),
  /** Read by the pay rules: whether hours worked on a trade count toward overtime. */
  tradeHoursCountTowardOvertime: z.boolean(),
});
export type TradeRules = z.infer<typeof tradeRulesSchema>;

/** Every rule off: what a department has before it sets anything. */
export const TRADE_RULES_OFF: TradeRules = {
  eligibility: null,
  paybackMaxDays: null,
  maxContinuousHours: null,
  vehicleWarningHours: null,
  unforeseen: null,
  regularScheduleOnly: false,
  noShow: { bankId: null, charge: 'absent_for', bar: null },
  tradeHoursCountTowardOvertime: false,
};

/** Record or void a no-show on a traded shift. */
export const recordTradeNoShowSchema = z.object({
  tradeId: z.uuid(),
  assignmentId: z.uuid('Choose the shift'),
  note: z.string().trim().min(5, 'Explain what happened (at least 5 characters)').max(300),
});
export const voidTradeNoShowSchema = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(5, 'Explain why (at least 5 characters)').max(300),
});

/** The rules wizard's live preview: member A's shift on one date, member B's on the payback date. */
export const tradePreviewSchema = z.object({
  memberA: z.uuid('Choose member A'),
  memberB: z.uuid('Choose member B'),
  dateA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  dateB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
}).refine((v) => v.memberA !== v.memberB, { path: ['memberB'], message: 'Choose two different members' });
