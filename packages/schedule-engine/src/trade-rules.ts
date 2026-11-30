import type { PayRules } from './pay';

/**
 * A department's trade rules (the same shape as `TradeRules` in @soma/validators and the database's
 * `app.trade_rules_doc()`). Kept structural here so the engine does not depend on the validators.
 */
export type TradeRulesDoc = {
  eligibility: { bankIds: string[]; minHours: number } | null;
  paybackMaxDays: number | null;
  maxContinuousHours: number | null;
  vehicleWarningHours: number | null;
  unforeseen: { withinHours: number; max: number; months: number; notifyDutyOfficer: boolean } | null;
  regularScheduleOnly: boolean;
  noShow: { bankId: string | null; charge: 'absent_for' | 'no_show'; bar: { count: number; windowMonths: number; barMonths: number } | null };
  tradeHoursCountTowardOvertime: boolean;
};

const num = (n: number): string => String(Math.round((n + Number.EPSILON) * 100) / 100);
const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Plain-English sentences for the trade rules, one per rule that is on. Pure. */
export function describeTradeRules(r: TradeRulesDoc, bankLabel: (id: string) => string): string[] {
  const lines: string[] = [];
  if (r.eligibility) {
    const banks = r.eligibility.bankIds.map(bankLabel);
    lines.push(`To trade, each member needs at least ${num(r.eligibility.minHours)} h in ${list(banks)}${banks.length > 1 ? ' combined' : ''}.`);
  }
  if (r.paybackMaxDays !== null) {
    const d = plural(r.paybackMaxDays, 'day');
    lines.push(`A trade must be paid back within ${d}: the two shifts can be at most ${d} apart.`);
  }
  if (r.maxContinuousHours !== null) lines.push(`Nobody may work more than ${num(r.maxContinuousHours)} h in a row including a traded shift.`);
  if (r.vehicleWarningHours !== null) {
    lines.push(`After ${num(r.vehicleWarningHours)} h on duty in a row, a member must not drive or operate a vehicle (shown as a warning).`);
  }
  if (r.unforeseen) {
    const u = r.unforeseen;
    lines.push(
      `A trade for a shift starting within ${num(u.withinHours)} h is a same-day trade: at most ${num(u.max)} per member in any ${plural(u.months, 'month')}` +
        `${u.notifyDutyOfficer ? ', and the duty officer is notified' : ''}.`,
    );
  }
  if (r.regularScheduleOnly) lines.push('Only shifts on the normal schedule can be traded (not overtime).');
  const ns = r.noShow;
  if (ns.bankId) {
    const who = ns.charge === 'no_show' ? 'the member who did not show' : 'the member who traded the shift away';
    lines.push(`A no-show is charged to the ${bankLabel(ns.bankId)} bank of ${who}, unpaid.`);
  } else if (ns.bar) {
    lines.push('A no-show is recorded but no leave is charged.');
  }
  if (ns.bar) {
    lines.push(`${plural(ns.bar.count, 'no-show')} within ${plural(ns.bar.windowMonths, 'month')} bar the member from trading for ${plural(ns.bar.barMonths, 'month')}.`);
  }
  if (lines.length === 0) lines.push('No trade rules are set: any two members may trade, subject to officer approval.');
  lines.push(r.tradeHoursCountTowardOvertime ? 'Trade hours count toward overtime.' : 'Trade hours do not count toward overtime.');
  return lines;
}

/**
 * Integration point for the pay rules: the department's trade-rules flag decides whether hours worked on a
 * trade count toward the overtime threshold. Returns a copy; the input is not changed.
 */
export function withTradeOvertimeFlag(rules: PayRules, countsTowardOvertime: boolean): PayRules {
  return {
    ...rules,
    assignments: { ...rules.assignments, trade: { ...rules.assignments.trade, countsTowardFlsa: countsTowardOvertime } },
  };
}
