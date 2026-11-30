import type { AccrualPolicy } from './accrual';
import type { Explain } from './explain';
import type { HolidayOccurrence } from './holidays';
import type { IsoDate } from './time';
import { addDays, daysBetween } from './time';

export type WorkType = 'regular' | 'overtime' | 'trade' | 'holdover' | 'callback' | 'acting' | 'training' | 'detail';

export const WORK_TYPES: readonly WorkType[] = ['regular', 'overtime', 'trade', 'holdover', 'callback', 'acting', 'training', 'detail'];

/** Work types that are extra hours (not part of the member's schedule) unless a segment says otherwise. */
export const EXTRA_WORK_TYPES: readonly WorkType[] = ['overtime', 'holdover', 'callback'];

export type AssignmentPay = {
  code: string;
  multiplier: number;
  /** Whether these hours move the member toward the work-period threshold. Default true. */
  countsTowardFlsa?: boolean;
  /** Guaranteed paid hours (e.g. callbacks); the shortfall is paid but is not time worked. */
  minimumHours?: number;
};

/**
 * How a leave type counts toward the work-period overtime threshold:
 * - none: never
 * - all: like time worked
 * - scheduled_only: only toward overtime that is built into the schedule. Scheduled shifts see the
 *   leave hours; extra hours (overtime, holdover, callback) are measured without them.
 */
export type LeaveOvertimeMode = 'none' | 'all' | 'scheduled_only';
export const LEAVE_OVERTIME_MODES: readonly LeaveOvertimeMode[] = ['none', 'all', 'scheduled_only'];

export type LeaveOvertimeRule = {
  mode: LeaveOvertimeMode;
  /**
   * Pay code for the part of the leave that falls above the threshold, paid at the work period's
   * overtime multiplier. Null or absent: the whole leave is paid straight under the leave's own code.
   */
  overtimePortionCode?: string | null;
};

export type CompTimeRules = {
  mode: 'never' | 'always' | 'member_choice';
  /** Accrual multiplier: comp hours credited per overtime hour. */
  multiplier: number;
  bankKey: string | null;
  /** Multiplier applied when comp hours are used as leave or paid out. Default 1. */
  useMultiplier?: number;
  /** Comp hours not used within this many days of being earned expire (oldest first). Null: never. */
  useByDays?: number | null;
  /** Maximum comp balance; overtime that would go above it is paid in cash. Null: no cap. */
  cap?: number | null;
  /** Pay code for member-elected payouts of comp hours. Defaults to the work period's overtime code. */
  payoutCode?: string | null;
};

/** A flat hourly add-on (acting, field training officer, instructor...): dollars per hour on top of the rate. */
export type PayAdder = {
  key: string;
  label: string;
  /** Pay code the add-on is reported under. */
  code: string;
  amountPerHour: number;
  /** Shift types it applies to; empty or absent: every type. */
  workTypes?: WorkType[];
  /** Only when the shift is at least this many consecutive hours (then on all of its hours). */
  minConsecutiveHours?: number | null;
  /** Only members holding one of these rank keys; empty or absent: any rank. */
  ranks?: string[];
  /** Only members holding one of these role keys; empty or absent: any role. */
  roles?: string[];
  /** Whether the add-on is part of the overtime rate (overtime hours pay add-on × the overtime multiplier). */
  includeInOvertimeRate: boolean;
};

/** A yearly amount for holding a credential, paid in equal installments each pay period. */
export type PaySupplement = {
  key: string;
  label: string;
  code: string;
  /** Credential type key the member must hold (valid on the pay period's last day). */
  credentialType: string;
  amountPerYear: number;
  /** Installments per year (e.g. 26 for bi-weekly pay). */
  installments: number;
};

export type HolidayPolicy = {
  /** Pay code for holidays taken as pay. */
  payCode: string;
  /** What a member gets when they have not elected (or elected too late). */
  defaultElection: 'pay' | 'comp';
  /** Comp hours credited per holiday hour when comp is elected (e.g. 0.5). */
  compFactor: number;
  /**
   * Until when an election counts: the end of the holiday's pay period, or N days after the observed
   * date. Later elections are ignored and the default applies.
   */
  electionWindow: { kind: 'pay_period' } | { kind: 'days'; days: number };
};

export type PayRules = {
  payPeriod: AccrualPolicy['period'];
  /** FLSA 7(k)-style work period: hours worked above `threshold` are paid at `multiplier` under `code`. */
  workPeriod: { days: number; anchor: IsoDate; threshold: number; multiplier: number; code: string };
  /** How contract and federal overtime combine on the same hour. */
  overtimeCombination: 'highest' | 'stack';
  assignments: Record<WorkType, AssignmentPay>;
  compTime: CompTimeRules;
  /** Per leave type key: how it counts toward overtime. Absent: the leave type's "counts as worked" flag. */
  leaveOvertime?: Record<string, LeaveOvertimeRule>;
  adders?: PayAdder[];
  supplements?: PaySupplement[];
  /** How holidays on the department calendar are paid. Absent or null: holidays are not credited. */
  holidays?: HolidayPolicy | null;
};

export type WorkSegment = {
  id: string;
  date: IsoDate;
  hours: number;
  type: WorkType;
  /** Part of the member's schedule? Default: every type except overtime, holdover and callback. */
  scheduled?: boolean;
};
export type LeaveSegment = {
  id: string;
  date: IsoDate;
  hours: number;
  code: string;
  countsAsWorked: boolean;
  /** Leave bank the hours come out of (comp time used is paid at the comp use multiplier). */
  bankKey?: string | null;
};

/** Facts about the member that add-ons and supplements check. */
export type PayMember = { rankKey?: string | null; roles?: readonly string[]; credentialTypes?: readonly string[] };

export type HolidayElection = { holidayKey: string; date: IsoDate; choice: 'pay' | 'comp'; madeOn: IsoDate };

/** A signed comp-bank ledger entry (earn +, use/payout/expire −). */
export type CompEntry = { date: IsoDate; hours: number };

export type PayLineSource = 'work' | 'leave' | 'callback_minimum' | 'adder' | 'supplement' | 'holiday' | 'comp_payout';

export type PayLine = {
  code: string;
  multiplier: number;
  hours: number;
  /** Hourly rate for hour-based lines; dollars per hour for add-ons; the installment for supplements. */
  rate: number | null;
  amount: number | null;
  source: PayLineSource;
  /** Overtime taken as comp time instead of cash: carries no amount. */
  compensated: boolean;
  explain: Explain[];
};

export type PayResult = {
  lines: PayLine[];
  /** Paid hours (add-on and supplement lines are dollars on top, not hours). */
  totalHours: number;
  totalAmount: number | null;
  comp: {
    bankKey: string | null;
    /** Comp hours credited this period (overtime and holidays). */
    hours: number;
    /** Comp hours paid out this period, by request. */
    payouts?: { id: string; hours: number }[];
    /** Comp hours that expire unused by the end of this period. */
    expired?: number;
    /** Overtime hours paid in cash because the comp bank was at its cap. */
    overCapHours?: number;
  };
  explain: Explain[];
};

const round2 = (n: number): number => (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-9)) / 100;

/** The work period (a block of `days` aligned to the anchor) that contains `date`. */
export function workPeriodOf(wp: PayRules['workPeriod'], date: IsoDate): { start: IsoDate; endExclusive: IsoDate } {
  const blocks = Math.floor(daysBetween(wp.anchor, date) / wp.days);
  const start = addDays(wp.anchor, blocks * wp.days);
  return { start, endExclusive: addDays(start, wp.days) };
}

export type CompLot = { date: IsoDate; remaining: number; expiresOn: IsoDate | null };

/**
 * Comp-bank lots, oldest first: every positive entry is a lot and every negative entry uses up the
 * oldest lots first. A lot expires on `date + useByDays` (usable through the day before). Returns the
 * hours that have expired by `asOfExclusive` and are still unused, and the remaining lots.
 */
export function compTimeLots(entries: readonly CompEntry[], useByDays: number | null | undefined, asOfExclusive: IsoDate): { expired: number; lots: CompLot[] } {
  const sorted = [...entries].filter((e) => e.date < asOfExclusive && e.hours !== 0)
    .sort((a, b) => (a.date === b.date ? b.hours - a.hours : a.date < b.date ? -1 : 1));
  const lots: CompLot[] = [];
  let debt = 0;
  for (const e of sorted) {
    if (e.hours > 0) {
      const lot = { date: e.date, remaining: e.hours, expiresOn: useByDays ? addDays(e.date, useByDays) : null };
      const pay = Math.min(debt, lot.remaining);
      lot.remaining = round2(lot.remaining - pay);
      debt = round2(debt - pay);
      lots.push(lot);
    } else {
      let need = -e.hours;
      for (const lot of lots) {
        if (need <= 0) break;
        const take = Math.min(lot.remaining, need);
        lot.remaining = round2(lot.remaining - take);
        need = round2(need - take);
      }
      debt = round2(debt + need);
    }
  }
  const open = lots.filter((l) => l.remaining > 0);
  const expired = round2(open.filter((l) => l.expiresOn !== null && l.expiresOn < asOfExclusive).reduce((s, l) => s + l.remaining, 0));
  return { expired, lots: open.filter((l) => !(l.expiresOn !== null && l.expiresOn < asOfExclusive)) };
}

type Piece = Omit<PayLine, 'amount'> & {
  /** Comp hours this piece would credit when compensated. */
  compCredit: number;
  /** Set when `rate` is fixed (add-ons, supplements) rather than the member's hourly rate. */
  fixedRate: boolean;
  /** Supplements: a fixed amount with no hours. */
  fixedAmount?: number;
  date: IsoDate;
};

type Event =
  | { date: IsoDate; id: string; kind: 'work'; seg: WorkSegment }
  | { date: IsoDate; id: string; kind: 'leave'; seg: LeaveSegment };

function adderApplies(a: PayAdder, seg: WorkSegment, member: PayMember): string | null {
  if (a.workTypes?.length && !a.workTypes.includes(seg.type)) return null;
  if (a.minConsecutiveHours && seg.hours < a.minConsecutiveHours) return null;
  if (a.ranks?.length && !(member.rankKey && a.ranks.includes(member.rankKey))) return null;
  if (a.roles?.length && !a.roles.some((r) => member.roles?.includes(r))) return null;
  const why: string[] = [];
  if (a.workTypes?.length) why.push(`${seg.type} shift`);
  if (a.minConsecutiveHours) why.push(`${round2(seg.hours)} h in a row (at least ${a.minConsecutiveHours} h)`);
  if (a.ranks?.length) why.push(`rank ${member.rankKey}`);
  if (a.roles?.length) why.push(`role ${a.roles.filter((r) => member.roles?.includes(r)).join(', ')}`);
  return why.length ? why.join('; ') : 'applies to all hours';
}

/**
 * Hours and dollars by pay code for one member and pay period. Pure: callers supply every segment
 * from the start of the earliest work period touching the period, so overtime thresholds are right
 * even when the work period is longer than the pay period. Segments before the period only move
 * the running total; only segments inside the period produce lines.
 */
export function computePay(input: {
  rules: PayRules;
  hourlyRate: number | null;
  prefersComp: boolean;
  segments: WorkSegment[];
  leave: LeaveSegment[];
  period: { start: IsoDate; endExclusive: IsoDate };
  /** Rank, roles and credentials for add-ons and supplements. */
  member?: PayMember;
  /** Holidays on the department calendar (observed dates); only those inside the period are credited. */
  holidays?: HolidayOccurrence[];
  /** The member's holiday elections (latest valid one wins). */
  holidayElections?: HolidayElection[];
  /** Comp bank ledger entries dated before the period ends (for the cap and expiry). */
  compBank?: CompEntry[];
  /** Approved comp payout requests to pay this period. */
  compPayouts?: { id: string; hours: number }[];
}): PayResult {
  const { rules, hourlyRate, period } = input;
  const member = input.member ?? {};
  const wp = rules.workPeriod;
  const ct = rules.compTime;
  const useMult = ct.useMultiplier ?? 1;
  const inPeriod = (d: IsoDate) => d >= period.start && d < period.endExclusive;
  const comp = ct.mode === 'always' || (ct.mode === 'member_choice' && input.prefersComp);

  const events: Event[] = [
    ...input.segments.filter((s) => s.hours > 0).map((seg): Event => ({ date: seg.date, id: seg.id, kind: 'work', seg })),
    ...input.leave.filter((l) => l.hours > 0).map((seg): Event => ({ date: seg.date, id: seg.id, kind: 'leave', seg })),
  ].sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.date < b.date ? -1 : 1));

  // Two running totals per work period: everything that counts, and the basis for extra hours
  // (which leaves out leave that counts only toward scheduled overtime).
  const running = new Map<IsoDate, number>();
  const extraBasis = new Map<IsoDate, number>();
  const pieces: Piece[] = [];
  const explain: Explain[] = [];

  const piece = (p: Omit<Piece, 'fixedRate' | 'compCredit' | 'rate'> & Partial<Pick<Piece, 'fixedRate' | 'compCredit' | 'rate'>>) => {
    if (p.hours <= 0 && p.fixedAmount === undefined) return;
    pieces.push({ rate: hourlyRate, fixedRate: false, compCredit: 0, ...p, hours: round2(p.hours) });
  };

  for (const ev of events) {
    const period0 = workPeriodOf(wp, ev.date).start;
    const total = running.get(period0) ?? 0;
    const basis = extraBasis.get(period0) ?? 0;

    if (ev.kind === 'leave') {
      const s = ev.seg;
      const rule = rules.leaveOvertime?.[s.code];
      const mode: LeaveOvertimeMode = rule?.mode ?? (s.countsAsWorked ? 'all' : 'none');
      const above = mode === 'none' ? 0 : round2(Math.min(s.hours, Math.max(0, total + s.hours - wp.threshold)));
      if (mode !== 'none') running.set(period0, total + s.hours);
      if (mode === 'all') extraBasis.set(period0, basis + s.hours);
      if (!inPeriod(ev.date)) continue;
      const usedComp = !!ct.bankKey && s.bankKey === ct.bankKey && useMult !== 1;
      const mult = usedComp ? useMult : 1;
      const counts = { none: 'does not count toward', all: 'counts toward', scheduled_only: 'counts only toward scheduled overtime in' }[mode];
      const otCode = rule?.overtimePortionCode ?? null;
      const straight = otCode ? round2(s.hours - above) : s.hours;
      piece({ code: s.code, multiplier: mult, hours: straight, source: 'leave', compensated: false, date: ev.date,
        explain: [{ rule: 'pay.leave', message: `${round2(straight)} h of paid leave on ${ev.date} (${counts} the work-period threshold)${usedComp ? `; comp time used is paid at ${useMult}×` : ''}.` }] });
      if (otCode && above > 0) {
        const m = Math.max(mult, wp.multiplier);
        piece({ code: otCode, multiplier: m, hours: above, source: 'leave', compensated: false, date: ev.date,
          explain: [{ rule: 'pay.leave_overtime', message: `${above} h of ${s.code} leave on ${ev.date} fall above the ${wp.threshold} h threshold in the work period starting ${period0}: paid at ${m}× as ${otCode}.` }] });
      }
      continue;
    }

    const seg = ev.seg;
    const pay = rules.assignments[seg.type];
    if (!pay) throw new RangeError(`Pay rules have no code for assignment type "${seg.type}"`);
    const counts = pay.countsTowardFlsa !== false;
    const scheduled = seg.scheduled ?? !EXTRA_WORK_TYPES.includes(seg.type);
    const before = scheduled ? total : basis;
    const regularHours = counts ? Math.min(seg.hours, Math.max(0, wp.threshold - before)) : seg.hours;
    const flsaHours = counts ? round2(seg.hours - regularHours) : 0;
    if (counts) {
      running.set(period0, total + seg.hours);
      extraBasis.set(period0, basis + seg.hours);
    }
    if (!inPeriod(ev.date)) continue;

    const worked: { hours: number; multiplier: number; compensated: boolean }[] = [];
    const push = (hours: number, code: string, multiplier: number, why: Explain) => {
      if (hours <= 0) return;
      const compensated = comp && multiplier > 1;
      worked.push({ hours: round2(hours), multiplier, compensated });
      piece({ code, multiplier, hours, source: 'work', compensated, compCredit: compensated ? round2(hours * ct.multiplier) : 0, date: ev.date, explain: [why] });
    };

    push(regularHours, pay.code, pay.multiplier, {
      rule: 'pay.assignment',
      message: `${seg.type} on ${seg.date}: ${round2(regularHours)} h at ${pay.multiplier}× as ${pay.code}.`,
    });

    if (flsaHours > 0) {
      const federal = wp.multiplier;
      const basisNote = scheduled || basis === total ? '' : ` (extra hours are measured without leave that counts only toward scheduled overtime: ${round2(basis)} h counted before this shift)`;
      const at = `${round2(flsaHours)} h on ${seg.date} are above the ${wp.threshold} h threshold in the work period starting ${period0}${basisNote}`;
      if (rules.overtimeCombination === 'stack') {
        const m = 1 + (pay.multiplier - 1) + (federal - 1);
        push(flsaHours, wp.code, m, { rule: 'pay.flsa', message: `${at}: federal ${federal}× stacked on ${pay.code} ${pay.multiplier}× = ${round2(m)}× as ${wp.code}.` });
      } else if (federal > pay.multiplier) {
        push(flsaHours, wp.code, federal, { rule: 'pay.flsa', message: `${at}: federal ${federal}× is higher than ${pay.code} ${pay.multiplier}×, paid as ${wp.code}.` });
      } else {
        push(flsaHours, pay.code, pay.multiplier, { rule: 'pay.flsa', message: `${at}: ${pay.code} ${pay.multiplier}× is at least the federal ${federal}×, paid as ${pay.code}.` });
      }
    }

    if (pay.minimumHours && seg.hours < pay.minimumHours) {
      const shortfall = round2(pay.minimumHours - seg.hours);
      piece({ code: pay.code, multiplier: pay.multiplier, hours: shortfall, source: 'callback_minimum', compensated: false, date: ev.date,
        explain: [{ rule: 'pay.minimum', message: `${seg.type} minimum of ${pay.minimumHours} h on ${seg.date}: ${shortfall} h added to the ${round2(seg.hours)} h worked (not counted as time worked).` }] });
    }

    for (const a of rules.adders ?? []) {
      const why = adderApplies(a, seg, member);
      if (!why) continue;
      for (const w of worked) {
        const m = a.includeInOvertimeRate && !w.compensated ? w.multiplier : 1;
        piece({ code: a.code, multiplier: m, hours: w.hours, rate: a.amountPerHour, fixedRate: true, source: 'adder', compensated: false, date: ev.date,
          explain: [{ rule: 'pay.adder', message: `${a.label}: $${a.amountPerHour}/h on ${w.hours} h on ${seg.date} (${why})${m !== 1 ? `, at ${m}× because it is part of the overtime rate` : ''}.` }] });
      }
    }
  }

  // Holidays: credited in the pay period that holds the observed date.
  const hp = rules.holidays;
  if (hp) {
    for (const h of (input.holidays ?? []).filter((x) => inPeriod(x.observed))) {
      const windowEnd = hp.electionWindow.kind === 'pay_period' ? addDays(period.endExclusive, -1) : addDays(h.observed, hp.electionWindow.days);
      const valid = (input.holidayElections ?? []).filter((e) => e.holidayKey === h.key && e.date === h.observed && e.madeOn <= windowEnd);
      const late = (input.holidayElections ?? []).some((e) => e.holidayKey === h.key && e.date === h.observed && e.madeOn > windowEnd);
      const elected = valid.sort((a, b) => (a.madeOn < b.madeOn ? -1 : a.madeOn > b.madeOn ? 1 : 0)).at(-1);
      let choice = elected?.choice ?? hp.defaultElection;
      const source = elected ? `elected ${elected.choice} on ${elected.madeOn}` : late ? `the election came after ${windowEnd}, so the default (${hp.defaultElection}) applies` : `no election, so the default (${hp.defaultElection}) applies`;
      if (choice === 'comp' && !ct.bankKey) choice = 'pay';
      const isComp = choice === 'comp';
      piece({ code: hp.payCode, multiplier: 1, hours: h.hours, source: 'holiday', compensated: isComp, compCredit: isComp ? round2(h.hours * hp.compFactor) : 0, date: h.observed,
        explain: [{ rule: 'pay.holiday', message: isComp
          ? `${h.label} (observed ${h.observed}): ${source}; ${h.hours} h × ${hp.compFactor} = ${round2(h.hours * hp.compFactor)} h comp credited to "${ct.bankKey}".`
          : `${h.label} (observed ${h.observed}): ${source}; ${h.hours} h paid as ${hp.payCode}.` }] });
    }
  }

  // Comp bank: expiry, payouts, then the cap on new credit.
  let expired = 0;
  let balance = 0;
  if (ct.bankKey && input.compBank) {
    const lots = compTimeLots(input.compBank, ct.useByDays, period.endExclusive);
    expired = lots.expired;
    balance = round2(input.compBank.filter((e) => e.date < period.endExclusive).reduce((s, e) => s + e.hours, 0) - expired);
    if (expired > 0) explain.push({ rule: 'pay.comp_expiry', message: `${expired} h of comp time earned more than ${ct.useByDays} days ago were not used and expire by ${addDays(period.endExclusive, -1)}.` });
  }
  const payouts: { id: string; hours: number }[] = [];
  if (ct.bankKey) {
    for (const p of input.compPayouts ?? []) {
      const hours = round2(Math.min(p.hours, Math.max(0, input.compBank ? balance : p.hours)));
      if (hours <= 0) {
        explain.push({ rule: 'pay.comp_payout', message: `A comp payout of ${p.hours} h was not paid: the comp balance is ${balance} h.` });
        continue;
      }
      balance = round2(balance - hours);
      payouts.push({ id: p.id, hours });
      const code = ct.payoutCode ?? wp.code;
      piece({ code, multiplier: useMult, hours, source: 'comp_payout', compensated: false, date: addDays(period.endExclusive, -1),
        explain: [{ rule: 'pay.comp_payout', message: `Comp payout requested by the member: ${hours} h${hours < p.hours ? ` (of ${p.hours} h asked; only ${hours} h were in the bank)` : ''} paid at ${useMult}× as ${code}.` }] });
    }
  }
  let overCapHours = 0;
  if (ct.cap !== null && ct.cap !== undefined) {
    let room = round2(ct.cap - balance);
    const ordered = pieces.filter((p) => p.compensated).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const p of ordered) {
      if (p.compCredit <= room + 1e-9) {
        room = round2(room - p.compCredit);
        continue;
      }
      const perHour = p.compCredit / p.hours;
      const keepHours = round2(Math.max(0, room) / perHour);
      const cashHours = round2(p.hours - keepHours);
      const why = { rule: 'pay.comp_cap', message: `The comp bank is capped at ${ct.cap} h, so ${cashHours} h on ${p.date} are paid in cash instead of comp.` };
      if (keepHours > 0) {
        pieces.push({ ...p, hours: cashHours, compensated: false, compCredit: 0, explain: [...p.explain, why] });
        p.hours = keepHours;
        p.compCredit = round2(keepHours * perHour);
      } else {
        p.compensated = false;
        p.compCredit = 0;
        p.explain = [...p.explain, why];
      }
      if (p.source !== 'holiday') overCapHours = round2(overCapHours + cashHours);
      room = round2(Math.max(0, room - p.compCredit));
    }
  }

  // Supplements: one installment per pay period for each credential the member holds.
  for (const s of rules.supplements ?? []) {
    if (!member.credentialTypes?.includes(s.credentialType)) continue;
    const amount = round2(s.amountPerYear / s.installments);
    piece({ code: s.code, multiplier: 1, hours: 0, rate: amount, fixedRate: true, fixedAmount: amount, source: 'supplement', compensated: false, date: period.start,
      explain: [{ rule: 'pay.supplement', message: `${s.label}: $${s.amountPerYear} a year for holding ${s.credentialType}, in ${s.installments} installments of $${amount}.` }] });
  }

  for (const start of new Set(events.filter((e) => inPeriod(e.date)).map((e) => workPeriodOf(wp, e.date).start))) {
    explain.push({
      rule: 'pay.work_period',
      message: `Work period starting ${start}: ${round2(running.get(start) ?? 0)} h counted so far against a ${wp.threshold} h threshold.`,
    });
  }

  const grouped = new Map<string, Piece>();
  for (const p of pieces) {
    const key = `${p.code}|${p.multiplier}|${p.source}|${p.compensated}|${p.fixedRate ? p.rate : ''}`;
    const g = grouped.get(key);
    if (!g) grouped.set(key, { ...p, explain: [...p.explain] });
    else {
      g.hours = round2(g.hours + p.hours);
      g.compCredit = round2(g.compCredit + p.compCredit);
      if (p.fixedAmount !== undefined) g.fixedAmount = round2((g.fixedAmount ?? 0) + p.fixedAmount);
      for (const e of p.explain) if (!g.explain.some((x) => x.message === e.message)) g.explain.push(e);
    }
  }

  const amountOf = (p: Piece): number | null => {
    if (p.compensated) return p.rate === null ? null : 0;
    if (p.fixedAmount !== undefined) return p.fixedAmount;
    return p.rate === null ? null : round2(p.rate * p.multiplier * p.hours);
  };
  const lines: PayLine[] = [...grouped.values()]
    .map((g): PayLine => ({
      code: g.code, multiplier: g.multiplier, hours: g.hours, rate: g.rate, amount: amountOf(g),
      source: g.source, compensated: g.compensated, explain: g.explain,
    }))
    .sort((a, b) => (a.code === b.code ? (a.multiplier === b.multiplier ? (a.source < b.source ? -1 : 1) : a.multiplier - b.multiplier) : a.code < b.code ? -1 : 1));

  const compHours = round2(pieces.filter((p) => p.compensated).reduce((s, p) => s + p.compCredit, 0));
  const hourLines = lines.filter((l) => l.source !== 'adder' && l.source !== 'supplement');
  return {
    lines,
    totalHours: round2(hourLines.reduce((s, l) => s + l.hours, 0)),
    totalAmount: hourlyRate === null ? null : round2(lines.reduce((s, l) => s + (l.amount ?? 0), 0)),
    comp: { bankKey: ct.bankKey, hours: compHours, payouts, expired, overCapHours },
    explain,
  };
}
