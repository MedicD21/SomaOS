import { describe, expect, it } from 'vitest';
import { isPermission } from '@soma/auth';
import { employeeGroupSchema, parsePayRulesJson, payCodeSchema, payRateSchema, payRulesSchema } from '../src/index';

const valid = () => ({
  payPeriod: { kind: 'fixed_days', days: 14, anchor: '2026-01-01' },
  workPeriod: { days: 28, anchor: '2026-01-01', threshold: 212, multiplier: 1.5, code: 'OT' },
  overtimeCombination: 'highest',
  assignments: {
    regular: { code: 'REG', multiplier: 1 },
    overtime: { code: 'OT', multiplier: 1.5 },
    trade: { code: 'REG', multiplier: 1 },
    holdover: { code: 'HOLD', multiplier: 1.5 },
    callback: { code: 'CALL', multiplier: 1.5, minimumHours: 2 },
    acting: { code: 'ACT', multiplier: 1 },
    training: { code: 'REG', multiplier: 1 },
    detail: { code: 'REG', multiplier: 1, countsTowardFlsa: false },
  },
  compTime: { mode: 'member_choice', multiplier: 1.5, bankKey: 'comp_time' },
});

describe('payRulesSchema', () => {
  it('accepts valid rules', () => {
    expect(payRulesSchema.safeParse(valid()).success).toBe(true);
  });

  it('requires a code for every assignment type', () => {
    const bad = valid() as { assignments: Record<string, unknown> };
    delete bad.assignments.holdover;
    const r = payRulesSchema.safeParse(bad);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['assignments', 'holdover']);
  });

  it('rejects impossible numbers', () => {
    const wp = (over: object) => ({ ...valid(), workPeriod: { ...valid().workPeriod, ...over } });
    expect(payRulesSchema.safeParse(wp({ days: 0 })).success).toBe(false);
    expect(payRulesSchema.safeParse(wp({ threshold: 0 })).success).toBe(false);
    expect(payRulesSchema.safeParse(wp({ multiplier: 0.5 })).success).toBe(false);
    expect(payRulesSchema.safeParse(wp({ multiplier: 9 })).success).toBe(false);
    expect(payRulesSchema.safeParse(wp({ code: '' })).success).toBe(false);
    expect(payRulesSchema.safeParse({ ...valid(), overtimeCombination: 'sum' }).success).toBe(false);
  });

  it('needs a comp bank whenever comp time is on', () => {
    const r = payRulesSchema.safeParse({ ...valid(), compTime: { mode: 'always', multiplier: 1.5, bankKey: null } });
    expect(r.error?.issues[0]).toMatchObject({ path: ['compTime', 'bankKey'] });
    expect(payRulesSchema.safeParse({ ...valid(), compTime: { mode: 'never', multiplier: 1.5, bankKey: null } }).success).toBe(true);
  });

  it('accepts leave overtime, comp extensions, add-ons, supplements and holidays', () => {
    const r = payRulesSchema.safeParse({
      ...valid(),
      compTime: { mode: 'member_choice', multiplier: 1, bankKey: 'comp_time', useMultiplier: 1.5, useByDays: 180, cap: 160, payoutCode: 'CPO' },
      leaveOvertime: { vacation: { mode: 'scheduled_only', overtimePortionCode: 'VACOT' }, sick: { mode: 'none' } },
      adders: [{ key: 'acting', label: 'Acting', code: 'ACTP', amountPerHour: 2, workTypes: ['acting'], minConsecutiveHours: 6, includeInOvertimeRate: false }],
      supplements: [{ key: 'cc', label: 'Critical care', code: 'CCS', credentialType: 'critical_care', amountPerYear: 360, installments: 26 }],
      holidays: { payCode: 'HOL', defaultElection: 'comp', compFactor: 0.5, electionWindow: { kind: 'days', days: 30 } },
    });
    expect(r.success).toBe(true);
  });

  it('rejects bad extension values with paths', () => {
    const at = (over: object) => payRulesSchema.safeParse({ ...valid(), ...over }).error?.issues[0]?.path;
    expect(at({ leaveOvertime: { vacation: { mode: 'sometimes' } } })).toEqual(['leaveOvertime', 'vacation', 'mode']);
    expect(at({ adders: [{ key: 'a', label: 'A', code: 'X', amountPerHour: 0, includeInOvertimeRate: true }] })).toEqual(['adders', 0, 'amountPerHour']);
    const dup = { key: 'a', label: 'A', code: 'X', amountPerHour: 1, includeInOvertimeRate: true };
    expect(at({ adders: [dup, dup] })).toEqual(['adders', 1, 'key']);
    expect(at({ supplements: [{ key: 's', label: 'S', code: 'X', credentialType: 'c', amountPerYear: 10, installments: 0 }] })).toEqual(['supplements', 0, 'installments']);
    expect(at({ compTime: { mode: 'never', multiplier: 1, bankKey: null }, holidays: { payCode: 'H', defaultElection: 'comp', compFactor: 1, electionWindow: { kind: 'pay_period' } } }))
      .toEqual(['holidays', 'defaultElection']);
    expect(at({ compTime: { ...valid().compTime, useByDays: 0 } })).toEqual(['compTime', 'useByDays']);
  });
});

describe('parsePayRulesJson', () => {
  it('explains malformed JSON and points at the failing path', () => {
    const bad = parsePayRulesJson('{ "workPeriod": ');
    expect(!bad.ok && bad.error).toContain('not valid JSON');
    const rules = valid();
    rules.workPeriod.threshold = -4;
    const r = parsePayRulesJson(JSON.stringify(rules));
    expect(!r.ok && r.error).toContain('workPeriod.threshold');
    expect(parsePayRulesJson(JSON.stringify(valid())).ok).toBe(true);
  });
});

describe('pay code, group and rate schemas', () => {
  it('derives keys and normalises blanks', () => {
    const c = payCodeSchema.parse({ label: 'Overtime 1.5', kind: 'overtime', multiplier: '1.5', countsTowardFlsa: 'on', exportCode: '' });
    expect(c).toMatchObject({ key: 'overtime_1_5', multiplier: 1.5, countsTowardFlsa: true, exportCode: null });
    expect(employeeGroupSchema.parse({ label: 'Line Firefighters' }).key).toBe('line_firefighters');
  });
  it('rejects a negative multiplier and unknown kinds', () => {
    expect(payCodeSchema.safeParse({ label: 'X', kind: 'overtime', multiplier: '-1' }).success).toBe(false);
    expect(payCodeSchema.safeParse({ label: 'X', kind: 'bonus', multiplier: '1' }).success).toBe(false);
  });
  it('validates a pay rate', () => {
    const base = { memberId: crypto.randomUUID(), effectiveFrom: '2026-07-01' };
    expect(payRateSchema.parse({ ...base, hourlyRate: '31.4567', note: '' })).toMatchObject({ hourlyRate: 31.4567, note: null });
    expect(payRateSchema.safeParse({ ...base, hourlyRate: '0' }).success).toBe(false);
    expect(payRateSchema.safeParse({ ...base, hourlyRate: '1001' }).success).toBe(false);
    expect(payRateSchema.safeParse({ ...base, hourlyRate: '12.34567' }).success).toBe(false);
  });
});

describe('permissions', () => {
  it('registers pay.view and pay.manage', () => {
    expect(isPermission('pay.view')).toBe(true);
    expect(isPermission('pay.manage')).toBe(true);
  });
});
