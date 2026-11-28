import { describe, expect, it } from 'vitest';
import { describeTradeRules, withTradeOvertimeFlag, type PayRules, type TradeRulesDoc } from '../src';

const OFF: TradeRulesDoc = {
  eligibility: null, paybackMaxDays: null, maxContinuousHours: null, vehicleWarningHours: null, unforeseen: null,
  regularScheduleOnly: false, noShow: { bankId: null, charge: 'absent_for', bar: null }, tradeHoursCountTowardOvertime: false,
};
const banks: Record<string, string> = { s: 'Sick', p: 'Personal' };
const label = (id: string) => banks[id] ?? 'an archived bank';

describe('describeTradeRules', () => {
  it('says so when nothing is set', () => {
    expect(describeTradeRules(OFF, label)).toEqual([
      'No trade rules are set: any two members may trade, subject to officer approval.',
      'Trade hours do not count toward overtime.',
    ]);
  });

  it('one sentence per rule', () => {
    expect(describeTradeRules({
      eligibility: { bankIds: ['s', 'p'], minHours: 48 },
      paybackMaxDays: 90,
      maxContinuousHours: 48,
      vehicleWarningHours: 24,
      unforeseen: { withinHours: 24, max: 2, months: 6, notifyDutyOfficer: true },
      regularScheduleOnly: true,
      noShow: { bankId: 's', charge: 'absent_for', bar: { count: 2, windowMonths: 12, barMonths: 12 } },
      tradeHoursCountTowardOvertime: true,
    }, label)).toEqual([
      'To trade, each member needs at least 48 h in Sick and Personal combined.',
      'A trade must be paid back within 90 days: the two shifts can be at most 90 days apart.',
      'Nobody may work more than 48 h in a row including a traded shift.',
      'After 24 h on duty in a row, a member must not drive or operate a vehicle (shown as a warning).',
      'A trade for a shift starting within 24 h is a same-day trade: at most 2 per member in any 6 months, and the duty officer is notified.',
      'Only shifts on the normal schedule can be traded (not overtime).',
      'A no-show is charged to the Sick bank of the member who traded the shift away, unpaid.',
      '2 no-shows within 12 months bar the member from trading for 12 months.',
      'Trade hours count toward overtime.',
    ]);
  });

  it('a no-show bar without a bank charge; one month and one no-show read naturally', () => {
    const lines = describeTradeRules({ ...OFF, noShow: { bankId: null, charge: 'no_show', bar: { count: 1, windowMonths: 1, barMonths: 1 } } }, label);
    expect(lines).toContain('A no-show is recorded but no leave is charged.');
    expect(lines).toContain('1 no-show within 1 month bar the member from trading for 1 month.');
  });
});

describe('withTradeOvertimeFlag', () => {
  it('sets whether trade hours count toward the overtime threshold, without changing the input', () => {
    const rules = { assignments: { trade: { code: 'TRD', multiplier: 1 } } } as unknown as PayRules;
    const on = withTradeOvertimeFlag(rules, true);
    const off = withTradeOvertimeFlag(rules, false);
    expect(on.assignments.trade.countsTowardFlsa).toBe(true);
    expect(off.assignments.trade.countsTowardFlsa).toBe(false);
    expect(rules.assignments.trade.countsTowardFlsa).toBeUndefined();
  });
});
