import { Temporal } from 'temporal-polyfill';
import type { Explain } from './explain';
import type { IsoDate } from './time';
import { addDays, daysBetween } from './time';

/** What `per_hours_worked` counts: hours worked only, or hours in paid status (worked plus paid leave). */
export type AccrualBasis = 'worked' | 'paid_status';

export type EarnRule =
  | { method: 'per_period'; hours: number }
  | { method: 'per_hours_worked'; perHours: number; earnHours: number; basis?: AccrualBasis }
  /** `on`: 'MM-DD' (default '01-01') or 'anniversary' (each hire anniversary). */
  | { method: 'annual_front_load'; hours: number; on?: string }
  | { method: 'manual' };

/** A one-off lump credited in the period containing the N-th service anniversary. */
export type AnniversaryGrant = { years: number; hours: number };

export type AccrualPolicy = {
  period: { kind: 'monthly' } | { kind: 'fixed_days'; days: number; anchor: IsoDate };
  /** At least one tier; the first has fromYears 0. The tier with the greatest fromYears ≤ years of service applies. */
  tiers: { fromYears: number; earn: EarnRule }[];
  /** Maximum balance; earning stops at the cap. null = no cap. */
  cap: number | null;
  /** No accrual until hireDate + N days. */
  waitingPeriodDays: number;
  /** Scale per_period earnings in the period containing the hire date by days employed. */
  prorateFirstPeriod: boolean;
  /** Multiplier by employment type (e.g. career_part_time: 0.5); absent = 1. */
  fractionByEmploymentType: Record<string, number>;
  negativeAllowed: boolean;
  /** Lump grants on service anniversaries, in addition to the tiers. Absent = none. */
  anniversaryGrants?: AnniversaryGrant[];
  /**
   * At resetOn ('MM-DD', local) balance above max is forfeited. max null = carry everything.
   * maxAgeYears: hours expire N years after they were earned (first in, first out); absent/null = never.
   * ageExpiryNeedsApproval: aged hours are held for a leave manager to expire or keep, instead of expiring automatically.
   */
  carryover: { max: number | null; resetOn: string | null; maxAgeYears?: number | null; ageExpiryNeedsApproval?: boolean };
};

export type AccrualFacts = {
  hireDate: IsoDate | null;
  employmentType: string;
  hoursWorked: number;
  /** Paid leave hours taken in the period (counted when the basis is 'paid_status'). */
  hoursPaidLeave?: number;
  balance: number;
  separatedOn: IsoDate | null;
};

export type Period = { start: IsoDate; endExclusive: IsoDate };

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const fmt = (n: number): string => String(round2(n));

/** Whole years of service on `on` (0 before the first anniversary or before hire). */
export function yearsOfService(hire: IsoDate, on: IsoDate): number {
  const years = Temporal.PlainDate.from(hire).until(Temporal.PlainDate.from(on), { largestUnit: 'years' }).years;
  return Math.max(0, years);
}

/** Accrual periods overlapping [from, toExclusive). */
export function accrualPeriods(p: AccrualPolicy['period'], from: IsoDate, toExclusive: IsoDate): Period[] {
  const out: Period[] = [];
  if (p.kind === 'monthly') {
    let start = Temporal.PlainDate.from(from).with({ day: 1 });
    while (start.toString() < toExclusive) {
      const next = start.add({ months: 1 });
      out.push({ start: start.toString(), endExclusive: next.toString() });
      start = next;
    }
    return out;
  }
  const blocks = Math.floor(daysBetween(p.anchor, from) / p.days);
  let start = addDays(p.anchor, blocks * p.days);
  while (start < toExclusive) {
    const next = addDays(start, p.days);
    out.push({ start, endExclusive: next });
    start = next;
  }
  return out;
}

const inPeriod = (d: IsoDate, p: Period): boolean => p.start <= d && d < p.endExclusive;

/** 'MM-DD' in a given year; a day that does not exist that year (02-29) falls on the last day of the month. */
function monthDayIn(year: number, mmdd: string): IsoDate {
  const [month, day] = mmdd.split('-').map(Number) as [number, number];
  return Temporal.PlainDate.from({ year, month, day }, { overflow: 'constrain' }).toString();
}

/** The date N years after `d` (29 February becomes 28 February in common years). */
export function addYears(d: IsoDate, years: number): IsoDate {
  return Temporal.PlainDate.from(d).add({ years }, { overflow: 'constrain' }).toString();
}

/** The date the front-load is credited in this period, if any. */
function frontLoadDate(on: string | undefined, hireDate: IsoDate | null, period: Period): IsoDate | null {
  const first = Number(period.start.slice(0, 4));
  const last = Number(period.endExclusive.slice(0, 4));
  for (let y = first; y <= last; y++) {
    let d: IsoDate;
    if (on === 'anniversary') {
      if (!hireDate || y <= Number(hireDate.slice(0, 4))) continue;
      d = addYears(hireDate, y - Number(hireDate.slice(0, 4)));
    } else {
      d = monthDayIn(y, on ?? '01-01');
    }
    if (inPeriod(d, period)) return d;
  }
  return null;
}

export function earnForPeriod(
  policy: AccrualPolicy,
  facts: AccrualFacts,
  period: Period,
): { hours: number; explain: Explain[] } {
  const explain: Explain[] = [];
  const none = (rule: string, message: string) => ({ hours: 0, explain: [{ rule, message }] });

  if (facts.separatedOn && facts.separatedOn <= period.start) {
    return none('accrual.separated', `Separated on ${facts.separatedOn}; nothing accrues from ${period.start}.`);
  }
  if (facts.hireDate && facts.hireDate >= period.endExclusive) {
    return none('accrual.not_hired', `Hired ${facts.hireDate}, after this period.`);
  }
  // Anniversary grants are one-off lumps: they do not wait for the waiting period and are not prorated.
  let granted = 0;
  const grantExplain: Explain[] = [];
  if (facts.hireDate) {
    for (const g of policy.anniversaryGrants ?? []) {
      const on = addYears(facts.hireDate, g.years);
      if (!inPeriod(on, period) || (facts.separatedOn && facts.separatedOn <= on)) continue;
      granted += g.hours;
      grantExplain.push({
        rule: 'accrual.anniversary_grant',
        message: `${g.years} year(s) of service on ${on}: a one-off ${fmt(g.hours)} h.`,
        data: { years: g.years, on },
      });
    }
  }

  let waiting: Explain | null = null;
  if (facts.hireDate && policy.waitingPeriodDays > 0) {
    const eligible = addDays(facts.hireDate, policy.waitingPeriodDays);
    if (eligible >= period.endExclusive) {
      waiting = { rule: 'accrual.waiting', message: `Waiting period of ${policy.waitingPeriodDays} days ends ${eligible}.` };
      if (granted === 0) return { hours: 0, explain: [waiting] };
    }
  }

  let hours = 0;
  let earn: EarnRule | null = null;
  if (waiting) {
    explain.push(waiting);
  } else {
    const lastDay = addDays(period.endExclusive, -1);
    const years = facts.hireDate ? yearsOfService(facts.hireDate, lastDay) : 0;
    const tier = [...policy.tiers].sort((a, b) => b.fromYears - a.fromYears).find((t) => t.fromYears <= years) ?? policy.tiers[0]!;
    explain.push({
      rule: 'accrual.tier',
      message: `${years} year(s) of service: tier from ${tier.fromYears} year(s), ${tier.earn.method}.`,
      data: { years, fromYears: tier.fromYears },
    });
    earn = tier.earn;
    switch (earn.method) {
      case 'per_period':
        hours = earn.hours;
        break;
      case 'per_hours_worked': {
        const paid = earn.basis === 'paid_status' ? (facts.hoursPaidLeave ?? 0) : 0;
        if (earn.basis === 'paid_status') {
          explain.push({ rule: 'accrual.basis', message: `Hours in paid status: ${fmt(facts.hoursWorked)} h worked + ${fmt(paid)} h paid leave.` });
        }
        hours = ((facts.hoursWorked + paid) / earn.perHours) * earn.earnHours;
        break;
      }
      case 'annual_front_load': {
        const on = frontLoadDate(earn.on, facts.hireDate, period);
        hours = on ? earn.hours : 0;
        if (on) explain.push({ rule: 'accrual.front_load', message: `Yearly ${fmt(earn.hours)} h credited for ${on}.` });
        break;
      }
      case 'manual':
        hours = 0;
        break;
    }

    if (
      policy.prorateFirstPeriod &&
      earn.method === 'per_period' &&
      facts.hireDate &&
      facts.hireDate > period.start &&
      facts.hireDate < period.endExclusive
    ) {
      const employed = daysBetween(facts.hireDate, period.endExclusive);
      const total = daysBetween(period.start, period.endExclusive);
      hours = (hours * employed) / total;
      explain.push({ rule: 'accrual.prorate', message: `Hired ${facts.hireDate}: ${employed} of ${total} days in the period.` });
    }
  }

  hours += granted;
  explain.push(...grantExplain);

  const fraction = policy.fractionByEmploymentType[facts.employmentType] ?? 1;
  if (fraction !== 1) {
    hours *= fraction;
    explain.push({ rule: 'accrual.fraction', message: `${facts.employmentType} earns ${fraction} of the full amount.` });
  }

  if (policy.cap !== null && facts.balance + hours > policy.cap) {
    const room = Math.max(0, policy.cap - facts.balance);
    explain.push({ rule: 'accrual.cap', message: `Capped at ${policy.cap} h: only ${fmt(room)} h can be added to a balance of ${fmt(facts.balance)} h.` });
    hours = room;
  }

  return { hours: round2(hours), explain };
}

export function yearEndCarryover(
  policy: AccrualPolicy,
  balance: number,
): { carried: number; expired: number; explain: Explain[] } {
  const max = policy.carryover.max;
  if (max === null || balance <= max) {
    return { carried: balance, expired: 0, explain: [{ rule: 'carryover.all', message: `${fmt(balance)} h carries over.` }] };
  }
  const expired = round2(balance - max);
  return {
    carried: max,
    expired,
    explain: [{ rule: 'carryover.max', message: `Carryover is limited to ${max} h; ${fmt(expired)} h expires.` }],
  };
}

export function canUse(
  policy: AccrualPolicy,
  balance: number,
  pendingHours: number,
  hours: number,
): { ok: boolean; explain: Explain[] } {
  const available = round2(balance - pendingHours);
  if (policy.negativeAllowed) {
    return { ok: true, explain: [{ rule: 'leave.balance', message: 'This leave type may go below zero.' }] };
  }
  if (hours <= available) {
    return { ok: true, explain: [{ rule: 'leave.balance', message: `${fmt(available)} h available.` }] };
  }
  return {
    ok: false,
    explain: [
      {
        rule: 'leave.balance',
        message: `Only ${fmt(available)} h available (balance ${fmt(balance)} h, ${fmt(pendingHours)} h already requested); ${fmt(hours)} h needed.`,
      },
    ],
  };
}

export function balanceOf(entries: { hours: number }[]): number {
  return round2(entries.reduce((sum, e) => sum + e.hours, 0));
}

/** A ledger row as the age rule sees it: positive hours form a lot dated `date`; negative hours use the oldest lots first. */
export type LedgerMovement = { date: IsoDate; hours: number };

/**
 * Hours that have reached the policy's maximum age on `asOf` (first in, first out).
 * Credits form lots; debits (uses, expiries, negative adjustments) consume the oldest lots first, and
 * pay off a negative balance before a later credit forms a lot. `waived` hours (aged hours a manager
 * already decided to keep, or is still deciding on) are taken from the oldest lots too, so they are
 * never proposed twice. Only movements on or before `asOf` count.
 */
export function ageExpiry(
  policy: AccrualPolicy,
  entries: LedgerMovement[],
  asOf: IsoDate,
  waived = 0,
): { expired: number; explain: Explain[] } {
  const years = policy.carryover.maxAgeYears ?? null;
  if (years === null || years <= 0) return { expired: 0, explain: [] };
  const sorted = entries
    .filter((e) => e.date <= asOf && e.hours !== 0)
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) => (a.date === b.date ? (b.hours > 0 ? 1 : 0) - (a.hours > 0 ? 1 : 0) || a.i - b.i : a.date < b.date ? -1 : 1));
  const lots: { date: IsoDate; hours: number }[] = [];
  let deficit = 0;
  const consume = (amount: number): number => {
    let left = amount;
    while (left > 0 && lots.length > 0) {
      const lot = lots[0]!;
      const take = Math.min(lot.hours, left);
      lot.hours = round2(lot.hours - take);
      left = round2(left - take);
      if (lot.hours <= 0) lots.shift();
    }
    return left;
  };
  for (const e of sorted) {
    if (e.hours > 0) {
      const paid = Math.min(deficit, e.hours);
      deficit = round2(deficit - paid);
      const rest = round2(e.hours - paid);
      if (rest > 0) lots.push({ date: e.date, hours: rest });
    } else {
      deficit = round2(deficit + consume(-e.hours));
    }
  }
  consume(waived);
  const agedLots = lots.filter((l) => addYears(l.date, years) <= asOf);
  const expired = round2(agedLots.reduce((s, l) => s + l.hours, 0));
  if (expired <= 0) return { expired: 0, explain: [] };
  const oldest = agedLots[0]!.date;
  return {
    expired,
    explain: [
      {
        rule: 'carryover.age',
        message: `Hours expire ${years} year(s) after they are earned: ${fmt(expired)} h earned on or before ${addYears(asOf, -years)} (oldest ${oldest}) is unused.`,
        data: { years, asOf, oldest },
      },
    ],
  };
}

/** Windows a leave type's use count is measured over. */
export const USE_PERIODS = ['calendar_year', 'rolling_12_months'] as const;
export type UsePeriod = (typeof USE_PERIODS)[number];
export type UseLimit = { maxUses: number | null; period: UsePeriod | null; minHoursPerUse: number | null };

/** The window a use on `on` is counted in: its calendar year, or the 12 months ending on that day. */
export function usePeriodRange(period: UsePeriod, on: IsoDate): Period {
  if (period === 'calendar_year') {
    const y = Number(on.slice(0, 4));
    return { start: `${y}-01-01`, endExclusive: `${y + 1}-01-01` };
  }
  const endExclusive = addDays(on, 1);
  return { start: Temporal.PlainDate.from(endExclusive).subtract({ months: 12 }).toString(), endExclusive };
}

/**
 * Use-count and minimum-length rules for one leave type. `priorUses` counts the member's pending and
 * approved requests of this type in the window (see usePeriodRange). The database (app.request_leave)
 * enforces the same rule with the same wording.
 */
export function checkUseLimit(limit: UseLimit, typeLabel: string, priorUses: number, hours: number, on: IsoDate): { ok: boolean; message: string } {
  if (limit.minHoursPerUse !== null && hours < limit.minHoursPerUse) {
    return { ok: false, message: `Minimum use: ${typeLabel} must be at least ${fmt(limit.minHoursPerUse)} h each time (this request is ${fmt(hours)} h).` };
  }
  if (limit.maxUses !== null && limit.period !== null && priorUses >= limit.maxUses) {
    const per = limit.period === 'calendar_year' ? 'calendar year' : '12 months';
    const where = limit.period === 'calendar_year' ? on.slice(0, 4) : `the 12 months to ${on}`;
    return {
      ok: false,
      message: `Use limit: ${typeLabel} can be used at most ${limit.maxUses} ${limit.maxUses === 1 ? 'time' : 'times'} per ${per} (${priorUses} already requested or approved in ${where}).`,
    };
  }
  return { ok: true, message: 'Within the use limit.' };
}
