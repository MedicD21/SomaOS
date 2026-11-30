import { describe, expect, it } from 'vitest';
import type { AccrualFacts, AccrualPolicy, Period } from '../src/accrual';
import { ageExpiry, checkUseLimit, earnForPeriod, usePeriodRange } from '../src/accrual';

/** Leave engine additions: front-load date, anniversary grants, paid-status basis, age expiry, use limits. */

const policy = (over: Partial<AccrualPolicy> = {}): AccrualPolicy => ({
  period: { kind: 'monthly' },
  tiers: [{ fromYears: 0, earn: { method: 'per_period', hours: 8 } }],
  cap: null,
  waitingPeriodDays: 0,
  prorateFirstPeriod: false,
  fractionByEmploymentType: {},
  negativeAllowed: false,
  carryover: { max: null, resetOn: null },
  ...over,
});
const facts = (over: Partial<AccrualFacts> = {}): AccrualFacts => ({
  hireDate: '2024-01-01',
  employmentType: 'career_full_time',
  hoursWorked: 0,
  balance: 0,
  separatedOn: null,
  ...over,
});
const month = (ym: string): Period => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { start: `${ym}-01`, endExclusive: `${next}-01` };
};

describe('annual_front_load on a configurable date', () => {
  const on = (date: string) => policy({ tiers: [{ fromYears: 0, earn: { method: 'annual_front_load', hours: 96, on: date } }] });

  it('credits the period containing the chosen month and day, not 1 January', () => {
    expect(earnForPeriod(on('07-01'), facts(), month('2026-07')).hours).toBe(96);
    expect(earnForPeriod(on('07-01'), facts(), month('2026-01')).hours).toBe(0);
  });

  it('works for fixed-day periods that straddle the date', () => {
    expect(earnForPeriod(on('07-01'), facts(), { start: '2026-06-26', endExclusive: '2026-07-10' }).hours).toBe(96);
  });

  it('defaults to 1 January when no date is set', () => {
    const p = policy({ tiers: [{ fromYears: 0, earn: { method: 'annual_front_load', hours: 96 } }] });
    expect(earnForPeriod(p, facts(), month('2026-01')).hours).toBe(96);
  });

  it('"anniversary" credits on each hire anniversary, not in the hire period itself', () => {
    const p = on('anniversary');
    const f = facts({ hireDate: '2020-03-15' });
    expect(earnForPeriod(p, f, month('2026-03')).hours).toBe(96);
    expect(earnForPeriod(p, f, month('2026-04')).hours).toBe(0);
    expect(earnForPeriod(p, f, month('2020-03')).hours).toBe(0);
  });

  it('a day that does not exist that year (02-29) falls on 28 February', () => {
    expect(earnForPeriod(on('02-29'), facts(), month('2027-02')).hours).toBe(96);
  });
});

describe('anniversary grants', () => {
  const p = policy({
    anniversaryGrants: [{ years: 1, hours: 80 }],
    tiers: [
      { fromYears: 0, earn: { method: 'per_period', hours: 0 } },
      { fromYears: 1, earn: { method: 'per_period', hours: 6.67 } },
    ],
  });
  const hired = facts({ hireDate: '2026-03-15' });

  it('grants the lump in the period containing the anniversary, on top of the tier', () => {
    const r = earnForPeriod(p, hired, month('2027-03'));
    expect(r.hours).toBe(86.67);
    expect(r.explain.some((e) => e.rule === 'accrual.anniversary_grant')).toBe(true);
    expect(earnForPeriod(p, hired, month('2027-02')).hours).toBe(0);
    expect(earnForPeriod(p, hired, month('2027-04')).hours).toBe(6.67);
  });

  it('is not granted to a member who separated before the anniversary, or without a hire date', () => {
    const sep = earnForPeriod(p, facts({ hireDate: '2026-03-15', separatedOn: '2027-03-10' }), month('2027-03'));
    expect(sep.explain.some((e) => e.rule === 'accrual.anniversary_grant')).toBe(false);
    const noHire = earnForPeriod(p, facts({ hireDate: null }), month('2027-03'));
    expect(noHire.hours).toBe(0);
    expect(noHire.explain.some((e) => e.rule === 'accrual.anniversary_grant')).toBe(false);
  });

  it('is granted while the waiting period still blocks tier earnings', () => {
    expect(earnForPeriod(policy({ ...p, waitingPeriodDays: 400 }), hired, month('2027-03')).hours).toBe(80);
  });

  it('respects the cap', () => {
    expect(earnForPeriod(policy({ ...p, cap: 50 }), facts({ hireDate: '2026-03-15', balance: 10 }), month('2027-03')).hours).toBe(40);
  });

  it('applies the employment-type fraction', () => {
    const f = policy({ ...p, fractionByEmploymentType: { career_part_time: 0.5 } });
    expect(earnForPeriod(f, facts({ hireDate: '2026-03-15', employmentType: 'career_part_time' }), month('2027-03')).hours).toBeCloseTo(43.34, 1);
  });

  it('can grant at several anniversaries', () => {
    const many = policy({ ...p, anniversaryGrants: [{ years: 1, hours: 80 }, { years: 10, hours: 40 }] });
    expect(earnForPeriod(many, facts({ hireDate: '2016-03-15' }), month('2026-03')).hours).toBe(46.67);
  });
});

describe('per_hours_worked basis', () => {
  it('paid_status counts worked plus paid leave hours; worked (default) counts only worked hours', () => {
    const paid = policy({ tiers: [{ fromYears: 0, earn: { method: 'per_hours_worked', perHours: 40, earnHours: 2, basis: 'paid_status' } }] });
    const worked = policy({ tiers: [{ fromYears: 0, earn: { method: 'per_hours_worked', perHours: 40, earnHours: 2 } }] });
    const f = facts({ hoursWorked: 120, hoursPaidLeave: 40 });
    const r = earnForPeriod(paid, f, month('2026-12'));
    expect(r.hours).toBe(8);
    expect(r.explain.some((e) => e.rule === 'accrual.basis')).toBe(true);
    expect(earnForPeriod(worked, f, month('2026-12')).hours).toBe(6);
  });
});

describe('ageExpiry (first in, first out)', () => {
  const aged = policy({ carryover: { max: null, resetOn: null, maxAgeYears: 3 } });

  it('expires hours earned N or more years ago that are still unused, oldest first', () => {
    const entries = [
      { date: '2023-01-31', hours: 10 },
      { date: '2023-06-30', hours: 10 },
      { date: '2024-01-31', hours: 10 },
      { date: '2024-02-10', hours: -12 }, // uses all of the first lot and 2 h of the second
    ];
    const r = ageExpiry(aged, entries, '2026-06-30');
    expect(r.expired).toBe(8);
    expect(r.explain[0]?.rule).toBe('carryover.age');
    expect(ageExpiry(aged, entries, '2026-06-29').expired).toBe(0);
  });

  it('counts earlier expiries and kept (waived) hours as gone from the oldest lots', () => {
    const entries = [{ date: '2023-01-31', hours: 10 }, { date: '2023-02-28', hours: 10 }, { date: '2026-01-31', hours: -4 }];
    expect(ageExpiry(aged, entries, '2026-02-27', 3).expired).toBe(3);
  });

  it('a negative balance is paid off by later earnings before they form lots', () => {
    expect(ageExpiry(aged, [{ date: '2020-01-01', hours: -5 }, { date: '2020-02-01', hours: 10 }], '2026-06-01').expired).toBe(5);
  });

  it('never expires more than the balance, and does nothing without maxAgeYears', () => {
    expect(ageExpiry(aged, [{ date: '2020-01-01', hours: 10 }, { date: '2026-01-01', hours: -15 }], '2026-06-01').expired).toBe(0);
    expect(ageExpiry(policy(), [{ date: '2020-01-01', hours: 10 }], '2026-06-01').expired).toBe(0);
  });
});

describe('checkUseLimit', () => {
  const limit = { maxUses: 2, period: 'calendar_year' as const, minHoursPerUse: 2 };

  it('allows up to the count and refuses the next with a clear message', () => {
    expect(checkUseLimit(limit, 'Personal', 1, 8, '2027-05-01').ok).toBe(true);
    const r = checkUseLimit(limit, 'Personal', 2, 8, '2027-05-01');
    expect(r.ok).toBe(false);
    expect(r.message).toBe('Use limit: Personal can be used at most 2 times per calendar year (2 already requested or approved in 2027).');
  });

  it('describes a rolling 12-month window', () => {
    const r = checkUseLimit({ maxUses: 1, period: 'rolling_12_months', minHoursPerUse: null }, 'Personal', 1, 8, '2027-05-01');
    expect(r.message).toBe('Use limit: Personal can be used at most 1 time per 12 months (1 already requested or approved in the 12 months to 2027-05-01).');
  });

  it('refuses a use shorter than the minimum', () => {
    const r = checkUseLimit(limit, 'Personal', 0, 1.5, '2027-05-01');
    expect(r.ok).toBe(false);
    expect(r.message).toBe('Minimum use: Personal must be at least 2 h each time (this request is 1.5 h).');
  });

  it('no limit means always ok', () => {
    expect(checkUseLimit({ maxUses: null, period: null, minHoursPerUse: null }, 'Vacation', 99, 0.5, '2027-05-01').ok).toBe(true);
  });

  it('usePeriodRange: calendar year and rolling 12 months', () => {
    expect(usePeriodRange('calendar_year', '2027-05-01')).toEqual({ start: '2027-01-01', endExclusive: '2028-01-01' });
    expect(usePeriodRange('rolling_12_months', '2027-05-01')).toEqual({ start: '2026-05-02', endExclusive: '2027-05-02' });
  });
});
