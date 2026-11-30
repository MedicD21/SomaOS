import { describe, expect, it } from 'vitest';
import {
  holidayDateStepSchema, holidayNameStepSchema, holidayRuleFromStep, payAddersStepSchema, payCompStepSchema, payHolidaysStepSchema,
  payPeriodsStepSchema, payRulesFromWizard, payRulesSchema, payWizardDefaults,
} from '../src';

const BASE = {
  payPeriod: { kind: 'fixed_days', days: 14, anchor: '2026-01-01' },
  workPeriod: { days: 28, anchor: '2026-01-01', threshold: 212, multiplier: 1.5, code: 'ot' },
  overtimeCombination: 'highest',
  assignments: Object.fromEntries(['regular', 'overtime', 'trade', 'holdover', 'callback', 'acting', 'training', 'detail'].map((t) => [t, { code: 'reg', multiplier: 1 }])),
  compTime: { mode: 'never', multiplier: 1.5, bankKey: 'comp_time' },
};
BASE.assignments.callback = { code: 'reg', multiplier: 1, minimumHours: 2 } as never;

const err = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  Object.fromEntries((r.error?.issues ?? []).map((i) => [i.path.join('.'), i.message]));

describe('holiday wizard steps', () => {
  it('name and hours', () => {
    expect(holidayNameStepSchema.safeParse({ label: 'New Year', key: '', hours: '8' }).success).toBe(true);
    expect(err(holidayNameStepSchema.safeParse({ label: '', hours: '0' }))).toMatchObject({ label: 'Required', hours: 'Enter hours between 0.25 and 48' });
  });

  it('date rules validate by kind and build the stored rule', () => {
    const fixed = holidayDateStepSchema.parse({ kind: 'fixed', month: '7', day: '4' });
    expect(holidayRuleFromStep(fixed)).toEqual({ kind: 'fixed', month: 7, day: 4 });
    expect(err(holidayDateStepSchema.safeParse({ kind: 'fixed', month: '2', day: '30' }))).toEqual({ day: 'Enter a day from 1 to 29' });
    const nth = holidayDateStepSchema.parse({ kind: 'nth_weekday', month: '11', weekday: '4', nth: '-1' });
    expect(holidayRuleFromStep(nth)).toEqual({ kind: 'nth_weekday', month: 11, weekday: 4, nth: -1 });
    expect(err(holidayDateStepSchema.safeParse({ kind: 'nth_weekday', month: '11', weekday: '', nth: '6' }))).toEqual({ weekday: 'Choose a weekday', nth: 'Choose which one' });
    expect(err(holidayDateStepSchema.safeParse({ kind: 'explicit', date: '2027-02-30' }))).toEqual({ date: 'Use YYYY-MM-DD' });
    expect(holidayRuleFromStep(holidayDateStepSchema.parse({ kind: 'explicit', date: '2027-09-17' }))).toEqual({ kind: 'explicit', date: '2027-09-17' });
  });
});

describe('pay rules wizard steps', () => {
  it('periods need days and a start for fixed periods', () => {
    const ok = { payKind: 'monthly', wpDays: '28', wpAnchor: '2026-01-01', threshold: '212', otMultiplier: '1.5', otCode: 'ot', combination: 'highest' };
    expect(payPeriodsStepSchema.safeParse(ok).success).toBe(true);
    expect(err(payPeriodsStepSchema.safeParse({ ...ok, payKind: 'fixed_days', payDays: '', payAnchor: 'x' }))).toEqual({ payDays: 'Enter 1 to 366 days', payAnchor: 'Use YYYY-MM-DD' });
  });

  it('comp needs a bank when on; blanks mean none', () => {
    expect(err(payCompStepSchema.safeParse({ mode: 'always', multiplier: '1', bankKey: '' }))).toEqual({ bankKey: 'Choose the leave bank comp time is credited to' });
    expect(payCompStepSchema.safeParse({ mode: 'never', multiplier: '1', bankKey: '', useByDays: '', cap: '' }).success).toBe(true);
    expect(err(payCompStepSchema.safeParse({ mode: 'never', multiplier: '1', useByDays: '1.5' }))).toEqual({ useByDays: 'Enter whole days' });
  });

  it('add-on rows parse comma lists and reject unknown shift types', () => {
    const row = { label: 'Acting', code: 'act', amountPerHour: '2', workTypes: 'acting', minConsecutiveHours: '6', ranks: '', roles: '', includeInOvertimeRate: false };
    expect(payAddersStepSchema.parse({ rows: [row] }).rows[0]!.workTypes).toEqual(['acting']);
    expect(payAddersStepSchema.safeParse({ rows: [{ ...row, workTypes: 'nights' }] }).success).toBe(false);
  });

  it('holidays need a pay code and factor only when on', () => {
    expect(payHolidaysStepSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(err(payHolidaysStepSchema.safeParse({ enabled: true, payCode: '', compFactor: '', windowKind: 'days', windowDays: '' })))
      .toEqual({ payCode: 'Required', compFactor: 'Required', windowDays: 'Required' });
  });

  it('round-trips: defaults from rules, then back to the same valid rules plus the new settings', () => {
    const data = payWizardDefaults(BASE);
    expect(data.periods).toMatchObject({ payKind: 'fixed_days', payDays: '14', threshold: '212' });
    data.comp = { ...data.comp, useMultiplier: '1.5', useByDays: '180', cap: '160', payoutCode: 'ot' };
    data.leaveOvertime = { rows: [{ leaveKey: 'vacation', mode: 'scheduled_only', overtimePortionCode: 'ot' }] };
    data.adders = { rows: [{ label: 'Field training officer', code: 'reg', amountPerHour: '2', workTypes: '', minConsecutiveHours: '', ranks: '', roles: 'fto', includeInOvertimeRate: true }] };
    data.supplements = { rows: [{ label: 'Critical care', code: 'reg', credentialType: 'cc', amountPerYear: '360', installments: '26' }] };
    data.holidays = { enabled: true, payCode: 'reg', defaultElection: 'comp', compFactor: '0.5', windowKind: 'pay_period', windowDays: '' };
    const doc = payRulesFromWizard(BASE, data);
    const parsed = payRulesSchema.parse(doc);
    expect(parsed.assignments.callback.minimumHours).toBe(2); // kept from the base
    expect(parsed.compTime).toMatchObject({ useMultiplier: 1.5, useByDays: 180, cap: 160, payoutCode: 'ot' });
    expect(parsed.adders![0]).toMatchObject({ key: 'field_training_officer', roles: ['fto'], includeInOvertimeRate: true });
    expect(parsed.supplements![0]).toMatchObject({ key: 'critical_care', installments: 26 });
    expect(parsed.holidays).toEqual({ payCode: 'reg', defaultElection: 'comp', compFactor: 0.5, electionWindow: { kind: 'pay_period' } });
    expect(payWizardDefaults(doc).adders).toEqual(data.adders);
    // Emptying a list removes it.
    expect(payRulesFromWizard(doc, { adders: { rows: [] } }).adders).toBeUndefined();
  });
});
