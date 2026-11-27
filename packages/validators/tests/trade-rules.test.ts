import { describe, expect, it } from 'vitest';
import {
  TRADE_RULES_OFF,
  tradeEligibilityStepSchema,
  tradeHoursStepSchema,
  tradeNoShowStepSchema,
  tradeRulesFromWizard,
  tradeRulesSchema,
  tradeRulesToWizard,
  tradeSameDayStepSchema,
} from '../src';

const SICK = '5b8a6f3c-1f1e-4c1a-9a55-2f1b8f0c9d11';
const PERSONAL = '6c8a6f3c-1f1e-4c1a-9a55-2f1b8f0c9d12';

const FULL = {
  eligibility: { bankIds: [SICK, PERSONAL], minHours: 48 },
  paybackMaxDays: 90,
  maxContinuousHours: 48,
  vehicleWarningHours: 24,
  unforeseen: { withinHours: 24, max: 2, months: 6, notifyDutyOfficer: true },
  regularScheduleOnly: true,
  noShow: { bankId: SICK, charge: 'absent_for' as const, bar: { count: 2, windowMonths: 12, barMonths: 12 } },
  tradeHoursCountTowardOvertime: false,
};

describe('trade rules document', () => {
  it('accepts every rule off and every rule on', () => {
    expect(tradeRulesSchema.parse(TRADE_RULES_OFF)).toEqual(TRADE_RULES_OFF);
    expect(tradeRulesSchema.parse(FULL)).toEqual(FULL);
  });

  it('rejects out-of-range numbers and an empty bank list', () => {
    expect(tradeRulesSchema.safeParse({ ...FULL, maxContinuousHours: 0 }).success).toBe(false);
    expect(tradeRulesSchema.safeParse({ ...FULL, eligibility: { bankIds: [], minHours: 1 } }).success).toBe(false);
    expect(tradeRulesSchema.safeParse({ ...FULL, unforeseen: { ...FULL.unforeseen, months: 0 } }).success).toBe(false);
  });
});

describe('trade rules wizard steps', () => {
  it('eligibility: off needs nothing; on needs a bank and an hour count', () => {
    expect(tradeEligibilityStepSchema.safeParse({ on: false, bankIds: [], minHours: '' }).success).toBe(true);
    const bad = tradeEligibilityStepSchema.safeParse({ on: true, bankIds: [], minHours: 'x' });
    expect(bad.success).toBe(false);
    const paths = bad.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['bankIds', 'minHours']));
    expect(tradeEligibilityStepSchema.safeParse({ on: true, bankIds: [SICK], minHours: '48' }).success).toBe(true);
  });

  it('hours: the vehicle warning cannot be later than the cap', () => {
    expect(tradeHoursStepSchema.safeParse({ capOn: true, maxHours: '24', vehicleOn: true, vehicleHours: '30' }).success).toBe(false);
    expect(tradeHoursStepSchema.safeParse({ capOn: true, maxHours: '48', vehicleOn: true, vehicleHours: '24' }).success).toBe(true);
  });

  it('same-day and no-show steps require their numbers when switched on', () => {
    expect(tradeSameDayStepSchema.safeParse({ on: true, withinHours: '24', max: '', months: '6', notify: true }).success).toBe(false);
    expect(tradeNoShowStepSchema.safeParse({ bankId: '', charge: 'absent_for', barOn: true, barCount: '2', windowMonths: '', barMonths: '12' }).success).toBe(false);
    expect(tradeNoShowStepSchema.safeParse({ bankId: '', charge: 'absent_for', barOn: false, barCount: '', windowMonths: '', barMonths: '' }).success).toBe(true);
  });

  it('round-trips a document through the wizard answers', () => {
    expect(tradeRulesFromWizard(tradeRulesToWizard(FULL))).toEqual(FULL);
    expect(tradeRulesFromWizard(tradeRulesToWizard(TRADE_RULES_OFF))).toEqual(TRADE_RULES_OFF);
  });

  it('answers for a switched-off rule are ignored', () => {
    const data = tradeRulesToWizard(FULL);
    data.eligibility = { ...data.eligibility, on: false };
    data.payback = { ...data.payback, on: false };
    const r = tradeRulesFromWizard(data);
    expect(r.eligibility).toBeNull();
    expect(r.paybackMaxDays).toBeNull();
  });
});
