import { describe, expect, it } from 'vitest';
import {
  accrualPolicySchema,
  leaveSetupBanksStepSchema,
  leaveSetupPoliciesStepSchema,
  leaveSetupTypesStepSchema,
  leaveTypeSchema,
  leaveTypeUseLimitSchema,
} from '../src/index';

const base = () => ({
  period: { kind: 'monthly' },
  tiers: [{ fromYears: 0, earn: { method: 'per_period', hours: 8 } }],
  cap: null,
  waitingPeriodDays: 0,
  prorateFirstPeriod: false,
  fractionByEmploymentType: {},
  negativeAllowed: false,
  carryover: { max: null, resetOn: null },
});

describe('accrualPolicySchema: leave engine additions', () => {
  it('older documents without the new settings stay valid', () => {
    expect(accrualPolicySchema.safeParse(base()).success).toBe(true);
  });

  it('accepts a front-load date (MM-DD or anniversary) and rejects anything else', () => {
    const tier = (on: string) => ({ ...base(), tiers: [{ fromYears: 0, earn: { method: 'annual_front_load', hours: 96, on } }] });
    expect(accrualPolicySchema.safeParse(tier('07-01')).success).toBe(true);
    expect(accrualPolicySchema.safeParse(tier('anniversary')).success).toBe(true);
    expect(accrualPolicySchema.safeParse(tier('13-01')).success).toBe(false);
    expect(accrualPolicySchema.safeParse(tier('July 1')).success).toBe(false);
  });

  it('accepts a paid-status basis for per-hours-worked tiers', () => {
    const p = { ...base(), tiers: [{ fromYears: 0, earn: { method: 'per_hours_worked', perHours: 40, earnHours: 1, basis: 'paid_status' } }] };
    expect(accrualPolicySchema.safeParse(p).success).toBe(true);
    expect(accrualPolicySchema.safeParse({ ...p, tiers: [{ ...p.tiers[0], earn: { ...p.tiers[0]!.earn, basis: 'scheduled' } }] }).success).toBe(false);
  });

  it('anniversary grants need whole years from 1, in increasing order, and non-negative hours', () => {
    expect(accrualPolicySchema.safeParse({ ...base(), anniversaryGrants: [{ years: 1, hours: 80 }, { years: 10, hours: 40 }] }).success).toBe(true);
    expect(accrualPolicySchema.safeParse({ ...base(), anniversaryGrants: [{ years: 0, hours: 80 }] }).success).toBe(false);
    expect(accrualPolicySchema.safeParse({ ...base(), anniversaryGrants: [{ years: 1, hours: -1 }] }).success).toBe(false);
    const r = accrualPolicySchema.safeParse({ ...base(), anniversaryGrants: [{ years: 5, hours: 8 }, { years: 5, hours: 8 }] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['anniversaryGrants', 1, 'years']);
  });

  it('age expiry: whole years from 1 to 50, with an optional approval flag', () => {
    const c = (o: Record<string, unknown>) => ({ ...base(), carryover: { max: null, resetOn: null, ...o } });
    expect(accrualPolicySchema.safeParse(c({ maxAgeYears: 3, ageExpiryNeedsApproval: true })).success).toBe(true);
    expect(accrualPolicySchema.safeParse(c({ maxAgeYears: null })).success).toBe(true);
    expect(accrualPolicySchema.safeParse(c({ maxAgeYears: 0 })).success).toBe(false);
    expect(accrualPolicySchema.safeParse(c({ maxAgeYears: 2.5 })).success).toBe(false);
  });
});

describe('leave type use limits', () => {
  it('reads blanks as no limit', () => {
    const t = leaveTypeSchema.parse({ label: 'Vacation', useLimitCount: '', useLimitPeriod: '', minHoursPerUse: '' });
    expect(t).toMatchObject({ useLimitCount: null, useLimitPeriod: null, minHoursPerUse: null });
  });

  it('accepts "2 uses per calendar year, minimum 2 h each"', () => {
    const t = leaveTypeSchema.parse({ label: 'Personal', useLimitCount: '2', useLimitPeriod: 'calendar_year', minHoursPerUse: '2' });
    expect(t).toMatchObject({ useLimitCount: 2, useLimitPeriod: 'calendar_year', minHoursPerUse: 2 });
  });

  it('a count needs a period and a period needs a count', () => {
    const noPeriod = leaveTypeUseLimitSchema.safeParse({ useLimitCount: '2', useLimitPeriod: '' });
    expect(noPeriod.success).toBe(false);
    expect(noPeriod.error?.issues[0]?.path).toEqual(['useLimitPeriod']);
    const noCount = leaveTypeUseLimitSchema.safeParse({ useLimitCount: '', useLimitPeriod: 'rolling_12_months' });
    expect(noCount.error?.issues[0]?.path).toEqual(['useLimitCount']);
  });

  it('rejects zero or fractional counts, unknown periods and non-positive minimums', () => {
    expect(leaveTypeUseLimitSchema.safeParse({ useLimitCount: '0', useLimitPeriod: 'calendar_year' }).success).toBe(false);
    expect(leaveTypeUseLimitSchema.safeParse({ useLimitCount: '1.5', useLimitPeriod: 'calendar_year' }).success).toBe(false);
    expect(leaveTypeUseLimitSchema.safeParse({ useLimitCount: '1', useLimitPeriod: 'fiscal_year' }).success).toBe(false);
    expect(leaveTypeUseLimitSchema.safeParse({ minHoursPerUse: '0' }).success).toBe(false);
  });
});

describe('leave setup wizard steps', () => {
  it('banks: needs at least one active bank', () => {
    expect(leaveSetupBanksStepSchema(0).safeParse({}).success).toBe(false);
    expect(leaveSetupBanksStepSchema(0).safeParse({}).error?.issues[0]?.message).toBe('Add at least one leave bank');
    expect(leaveSetupBanksStepSchema(2).safeParse({}).success).toBe(true);
  });

  it('types: needs at least one active leave type', () => {
    expect(leaveSetupTypesStepSchema(0).safeParse({}).success).toBe(false);
    expect(leaveSetupTypesStepSchema(1).safeParse({}).success).toBe(true);
  });

  it('policies: every bank needs a saved draft or an approved policy', () => {
    const r = leaveSetupPoliciesStepSchema(['Sick']).safeParse({});
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('Save a policy for: Sick');
    expect(leaveSetupPoliciesStepSchema([]).safeParse({}).success).toBe(true);
  });
});
