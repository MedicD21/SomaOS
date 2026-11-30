import type { AccrualPolicy, EarnRule } from './accrual';
import type { ShiftPattern } from './pattern';
import type { PayRules, WorkType } from './pay';
import { WORK_TYPES } from './pay';

/** Plain-English sentences for rule documents. Pure: the same document always gives the same lines. */

const num = (n: number): string => String(Math.round((n + Number.EPSILON) * 100) / 100);
const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const WORK_PLURAL: Partial<Record<WorkType, string>> = { callback: 'Callbacks' };

export function describePayRules(r: PayRules): string[] {
  const lines: string[] = [];
  lines.push(
    r.payPeriod.kind === 'monthly'
      ? 'Pay periods are calendar months.'
      : `Pay periods are ${plural(r.payPeriod.days, 'day')} long, starting ${r.payPeriod.anchor}.`,
  );
  const wp = r.workPeriod;
  lines.push(
    `Overtime starts after ${num(wp.threshold)} h worked in each ${wp.days}-day work period (starting ${wp.anchor}) and is paid at ${num(wp.multiplier)}x under "${wp.code}".`,
  );
  lines.push(
    r.overtimeCombination === 'highest'
      ? 'An hour that is both contract overtime and over the threshold is paid at the larger multiplier, once.'
      : 'An hour that is both contract overtime and over the threshold adds the premiums (for example 1.5x and 1.5x together pay 2x).',
  );
  for (const t of WORK_TYPES) {
    const a = r.assignments[t];
    lines.push(`${cap(t)} shifts are paid under "${a.code}" at ${num(a.multiplier)}x.`);
    if (a.countsTowardFlsa === false) lines.push(`${cap(t)} hours do not count toward the overtime threshold.`);
    if (a.minimumHours) {
      lines.push(`${WORK_PLURAL[t] ?? `${cap(t)} shifts`} are guaranteed ${num(a.minimumHours)} h; the top-up is paid but is not time worked.`);
    }
  }
  const c = r.compTime;
  if (c.mode === 'never') {
    lines.push('Overtime is never taken as comp time.');
  } else if (!c.bankKey) {
    lines.push('Comp time is switched on but no leave bank is chosen, so it cannot be credited yet.');
  } else if (c.mode === 'always') {
    lines.push(
      `Overtime and other premium hours are always taken as comp time: ${num(c.multiplier)}x the hours is credited to "${c.bankKey}" and no cash is paid for them.`,
    );
  } else {
    lines.push(
      `Members who ask for it take overtime and other premium hours as comp time (${num(c.multiplier)}x the hours credited to "${c.bankKey}"); everyone else is paid cash.`,
    );
  }
  if (c.bankKey) {
    if (c.useMultiplier !== undefined && c.useMultiplier !== 1) lines.push(`Comp time is paid at ${num(c.useMultiplier)}x when it is used or paid out.`);
    if (c.useByDays) lines.push(`Comp time not used within ${plural(c.useByDays, 'day')} of being earned expires, oldest first.`);
    if (c.cap !== null && c.cap !== undefined) lines.push(`The comp balance is capped at ${num(c.cap)} h; overtime that would go above it is paid in cash.`);
    if (c.mode !== 'never' || c.payoutCode) lines.push(`Members may ask to be paid out comp hours; approved payouts are paid under "${c.payoutCode ?? wp.code}" when the pay period closes.`);
  }
  for (const [code, rule] of Object.entries(r.leaveOvertime ?? {})) {
    const how = {
      none: 'does not count toward overtime',
      all: 'counts toward overtime like time worked',
      scheduled_only: 'counts toward overtime that is part of the schedule, but not toward extra hours',
    }[rule.mode];
    lines.push(`Leave "${code}" ${how}${rule.mode !== 'none' && rule.overtimePortionCode ? `; the part above the threshold is paid at ${num(wp.multiplier)}x under "${rule.overtimePortionCode}"` : ''}.`);
  }
  for (const a of r.adders ?? []) {
    const when: string[] = [];
    if (a.workTypes?.length) when.push(`on ${a.workTypes.join(', ')} shifts`);
    if (a.minConsecutiveHours) when.push(`after ${num(a.minConsecutiveHours)} consecutive hours`);
    if (a.ranks?.length) when.push(`for rank ${a.ranks.join(' or ')}`);
    if (a.roles?.length) when.push(`for role ${a.roles.join(' or ')}`);
    lines.push(`${a.label} adds $${num(a.amountPerHour)} an hour under "${a.code}"${when.length ? ` ${when.join(', ')}` : ' on every hour'}; it is ${a.includeInOvertimeRate ? 'included in' : 'not included in'} the overtime rate.`);
  }
  for (const s of r.supplements ?? []) {
    lines.push(`${s.label}: $${num(s.amountPerYear)} a year for holding "${s.credentialType}", paid as ${plural(s.installments, 'installment')} under "${s.code}".`);
  }
  const h = r.holidays;
  if (h) {
    lines.push(
      `Holidays on the department calendar are ${h.defaultElection === 'comp' ? 'taken as comp time' : 'paid'} unless the member chooses otherwise; pay is under "${h.payCode}" and comp is ${num(h.compFactor)} h per holiday hour.`,
    );
    lines.push(
      h.electionWindow.kind === 'pay_period'
        ? 'A choice counts only if it is made before the holiday’s pay period ends.'
        : `A choice counts only if it is made within ${plural(h.electionWindow.days, 'day')} of the holiday.`,
    );
  }
  return lines;
}

function describeEarn(e: EarnRule): string {
  switch (e.method) {
    case 'per_period':
      return `${num(e.hours)} h each period.`;
    case 'per_hours_worked':
      return e.basis === 'paid_status'
        ? `${num(e.earnHours)} h for every ${num(e.perHours)} h in paid status (worked plus paid leave).`
        : `${num(e.earnHours)} h for every ${num(e.perHours)} h worked.`;
    case 'annual_front_load':
      if (e.on === 'anniversary') return `${num(e.hours)} h credited on each hire anniversary.`;
      if (e.on && e.on !== '01-01') return `${num(e.hours)} h credited each year on ${e.on} (MM-DD).`;
      return `${num(e.hours)} h credited at the start of each year.`;
    case 'manual':
      return 'no automatic accrual; balances are changed by hand.';
  }
}

export function describeAccrualPolicy(p: AccrualPolicy): string[] {
  const lines: string[] = [];
  lines.push(
    p.period.kind === 'monthly'
      ? 'Accrual is calculated every month.'
      : `Accrual is calculated every ${plural(p.period.days, 'day')} (starting ${p.period.anchor}).`,
  );
  for (const t of p.tiers) lines.push(`From ${plural(t.fromYears, 'year')} of service: ${describeEarn(t.earn)}`);
  for (const g of p.anniversaryGrants ?? []) lines.push(`On completing ${plural(g.years, 'year')} of service: a one-off ${num(g.hours)} h.`);
  lines.push(p.cap === null ? 'There is no balance cap.' : `Earning stops when the balance reaches ${num(p.cap)} h.`);
  lines.push(
    p.waitingPeriodDays > 0
      ? `No accrual until ${plural(p.waitingPeriodDays, 'day')} after the hire date.`
      : 'Accrual starts on the hire date.',
  );
  lines.push(p.prorateFirstPeriod ? 'The first period is prorated by the days employed.' : 'The first period is not prorated.');
  for (const [type, f] of Object.entries(p.fractionByEmploymentType)) {
    lines.push(`${type} earns ${Math.round(f * 100)}% of the normal amount.`);
  }
  lines.push(p.negativeAllowed ? 'Balances may go negative.' : 'Balances cannot go negative.');
  if (p.carryover.resetOn === null) {
    lines.push('Balances carry over without limit.');
  } else if (p.carryover.max === null) {
    lines.push(`On ${p.carryover.resetOn}, the whole balance carries over.`);
  } else {
    lines.push(`On ${p.carryover.resetOn}, any balance above ${num(p.carryover.max)} h is forfeited.`);
  }
  const age = p.carryover.maxAgeYears ?? null;
  if (age !== null && age > 0) {
    lines.push(
      p.carryover.ageExpiryNeedsApproval
        ? `Hours still unused ${plural(age, 'year')} after they were earned (oldest first) are held for a leave manager to expire or keep.`
        : `Hours still unused ${plural(age, 'year')} after they were earned (oldest first) expire.`,
    );
  }
  return lines;
}

/** "1 on, 2 off" style runs for a cycle, starting at day 1. */
function cycleRuns(cycle: ShiftPattern['cycle']): string {
  const runs: string[] = [];
  let i = 0;
  while (i < cycle.length) {
    let j = i;
    while (j < cycle.length && cycle[j] === cycle[i]) j++;
    runs.push(`${j - i} ${cycle[i]}`);
    i = j;
  }
  return runs.join(', ');
}

export function describePattern(p: ShiftPattern, shiftKeys: string[]): string[] {
  const lines: string[] = [];
  lines.push(`The cycle is ${plural(p.cycle.length, 'day')}: ${cycleRuns(p.cycle)}.`);
  lines.push(`Each shift starts at ${p.shiftStart} and lasts ${num(p.shiftHours)} h.`);
  const onDays = p.cycle.filter((c) => c === 'on').length;
  lines.push(`That averages ${num((onDays / p.cycle.length) * 7 * p.shiftHours)} h per week.`);
  for (const k of shiftKeys) {
    const o = p.platoons[k];
    lines.push(o === undefined ? `Shift "${k}" has no offset yet.` : `Shift "${k}" starts the cycle ${plural(o, 'day')} after ${p.anchorDate}.`);
  }
  lines.push(p.kelly ? `Every ${p.kelly.everyNthShift}th shift is a Kelly day for the member in that Kelly group.` : 'There are no Kelly days.');
  return lines;
}
