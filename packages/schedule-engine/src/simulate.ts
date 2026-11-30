import type { AccrualFacts, AccrualPolicy, LedgerMovement, Period } from './accrual';
import { accrualPeriods, addYears, ageExpiry, earnForPeriod, yearEndCarryover } from './accrual';
import type { ShiftPattern } from './pattern';
import { expandPattern } from './pattern';
import type { LeaveSegment, PayResult, PayRules, WorkSegment, WorkType } from './pay';
import { computePay } from './pay';
import type { IsoDate } from './time';
import { addDays } from './time';

/** What-if runners: thin, pure wrappers on the real engines. They never read or write anything. */

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Pay for made-up shifts: `count` shifts of `hours` for each entry, one per day from `start`, in order.
 * Use it to see what a rule set does before any real shifts exist.
 */
export function samplePay(
  rules: PayRules,
  input: { hourlyRate: number | null; start: IsoDate; shifts: { type: WorkType; hours: number; count: number }[]; prefersComp?: boolean },
): PayResult {
  const segments: WorkSegment[] = [];
  let day = input.start;
  for (const s of input.shifts) {
    for (let i = 0; i < s.count; i++) {
      segments.push({ id: `sample:${segments.length}`.padEnd(20, '0'), date: day, hours: s.hours, type: s.type });
      day = addDays(day, 1);
    }
  }
  const leave: LeaveSegment[] = [];
  return computePay({
    rules,
    hourlyRate: input.hourlyRate,
    prefersComp: input.prefersComp ?? false,
    segments,
    leave,
    period: { start: input.start, endExclusive: day },
  });
}

export type AccrualProjectionRow = {
  period: Period;
  hours: number;
  /** Hours forfeited at the carryover reset that happened just before this period. */
  expired: number;
  balanceAfter: number;
  capped: boolean;
  explain: string[];
};

/** The next `count` accrual periods from the one containing `from`, with a running balance. */
export function projectAccrual(
  policy: AccrualPolicy,
  facts: AccrualFacts,
  from: IsoDate,
  count: number,
  opts: { hoursWorkedPerPeriod?: number; hoursPaidLeavePerPeriod?: number; balanceEarnedOn?: IsoDate } = {},
): AccrualProjectionRow[] {
  const horizon = addDays(from, (policy.period.kind === 'monthly' ? 31 : policy.period.days) * (count + 1));
  const periods = accrualPeriods(policy.period, from, horizon).slice(0, count);
  const rows: AccrualProjectionRow[] = [];
  let balance = facts.balance;
  // Ledger movements for the age rule: the starting balance is one lot (earned on balanceEarnedOn, default `from`).
  const movements: LedgerMovement[] = balance !== 0 ? [{ date: opts.balanceEarnedOn ?? from, hours: balance }] : [];
  periods.forEach((period, i) => {
    let expired = 0;
    const prev = periods[i - 1];
    const explain: string[] = [];
    if (prev && policy.carryover.resetOn) {
      for (let y = Number(prev.start.slice(0, 4)); y <= Number(period.start.slice(0, 4)); y++) {
        const reset = `${y}-${policy.carryover.resetOn}`;
        if (prev.start < reset && reset <= period.start) {
          const r = yearEndCarryover(policy, balance);
          expired += r.expired;
          balance = r.carried;
          if (r.expired > 0) movements.push({ date: reset, hours: -r.expired });
          explain.push(...r.explain.map((e) => e.message));
        }
      }
    }
    const e = earnForPeriod(
      policy,
      {
        ...facts,
        balance,
        hoursWorked: opts.hoursWorkedPerPeriod ?? facts.hoursWorked,
        hoursPaidLeave: opts.hoursPaidLeavePerPeriod ?? facts.hoursPaidLeave ?? 0,
      },
      period,
    );
    const lastDay = addDays(period.endExclusive, -1);
    balance = round2(balance + e.hours);
    if (e.hours > 0) movements.push({ date: lastDay, hours: e.hours });
    explain.push(...e.explain.map((x) => x.message));
    // Hours past the maximum age expire at the end of the period (the worker does the same).
    const aged = ageExpiry(policy, movements, lastDay);
    if (aged.expired > 0) {
      expired += aged.expired;
      balance = round2(balance - aged.expired);
      movements.push({ date: lastDay, hours: -aged.expired });
      explain.push(...aged.explain.map((x) => x.message));
    }
    rows.push({
      period,
      hours: e.hours,
      expired: round2(expired),
      balanceAfter: balance,
      capped: e.explain.some((x) => x.rule === 'accrual.cap'),
      explain,
    });
  });
  return rows;
}

/** How many accrual periods start within the year from `from` (12 monthly, 26 or 27 two-week periods). */
export function periodsInAYear(period: AccrualPolicy['period'], from: IsoDate): number {
  // Count from the start of the period containing `from`, so a mid-period start still gives 12 monthly
  // (or 26–27 two-week) periods instead of also counting the partial period at the far end.
  const anchor = accrualPeriods(period, from, addDays(from, 1))[0]?.start ?? from;
  const end = addYears(anchor, 1);
  return accrualPeriods(period, anchor, end).filter((p) => p.start >= anchor && p.start < end).length;
}

export type PatternComparison = {
  approved: IsoDate[];
  draft: IsoDate[];
  added: IsoDate[];
  removed: IsoDate[];
  approvedHours: number;
  draftHours: number;
  warnings: string[];
};

function datesOf(p: ShiftPattern | null, platoon: string, from: IsoDate, to: IsoDate, tz: string, label: string, warnings: string[]) {
  if (!p) return { dates: [] as IsoDate[], hours: 0 };
  if (p.platoons[platoon] === undefined) {
    warnings.push(`The ${label} has no offset for shift "${platoon}".`);
    return { dates: [] as IsoDate[], hours: 0 };
  }
  const shifts = expandPattern(p, platoon, from, to, tz);
  return { dates: shifts.map((s) => s.date), hours: round2(shifts.reduce((s, x) => s + x.hours, 0)) };
}

/** On-duty dates for one shift under the approved pattern and the draft, and exactly which dates change. */
export function comparePatterns(
  approved: ShiftPattern | null,
  draft: ShiftPattern,
  platoon: string,
  from: IsoDate,
  toExclusive: IsoDate,
  tz: string,
): PatternComparison {
  const warnings: string[] = [];
  const a = datesOf(approved, platoon, from, toExclusive, tz, 'approved pattern', warnings);
  const d = datesOf(draft, platoon, from, toExclusive, tz, 'draft', warnings);
  const aSet = new Set(a.dates);
  const dSet = new Set(d.dates);
  return {
    approved: a.dates,
    draft: d.dates,
    added: d.dates.filter((x) => !aSet.has(x)),
    removed: a.dates.filter((x) => !dSet.has(x)),
    approvedHours: a.hours,
    draftHours: d.hours,
    warnings,
  };
}
