import { describe, expect, it } from 'vitest';
import type { LeaveSegment, PayRules, WorkSegment, WorkType } from '../src/pay';
import { compTimeLots, computePay } from '../src/pay';

const rules = (over: Partial<PayRules> = {}): PayRules => ({
  payPeriod: { kind: 'fixed_days', days: 14, anchor: '2026-01-01' },
  workPeriod: { days: 28, anchor: '2026-01-01', threshold: 48, multiplier: 1.5, code: 'OT' },
  overtimeCombination: 'highest',
  assignments: {
    regular: { code: 'REG', multiplier: 1 },
    overtime: { code: 'OTX', multiplier: 1 },
    trade: { code: 'REG', multiplier: 1 },
    holdover: { code: 'HOLD', multiplier: 1 },
    callback: { code: 'CALL', multiplier: 1 },
    acting: { code: 'ACT', multiplier: 1 },
    training: { code: 'REG', multiplier: 1 },
    detail: { code: 'REG', multiplier: 1 },
  },
  compTime: { mode: 'never', multiplier: 1, bankKey: 'comp' },
  ...over,
});
const seg = (id: string, date: string, hours = 24, type: WorkType = 'regular'): WorkSegment => ({ id, date, hours, type });
const lv = (id: string, date: string, hours: number, code = 'VAC', extra: Partial<LeaveSegment> = {}): LeaveSegment => ({ id, date, hours, code, countsAsWorked: false, ...extra });
const ALL = { start: '2026-01-01', endExclusive: '2026-01-29' };
type In = Parameters<typeof computePay>[0];
const run = (r: PayRules, segments: WorkSegment[], extra: Partial<In> = {}) =>
  computePay({ rules: r, hourlyRate: 20, prefersComp: false, segments, leave: [], period: ALL, ...extra });
const line = (res: ReturnType<typeof computePay>, code: string) => res.lines.find((l) => l.code === code);

describe('leave toward overtime: none / all / scheduled only', () => {
  // 48 h threshold. Scheduled 24 h, 24 h vacation, scheduled 24 h, then 12 h of extra overtime.
  const work = [seg('a', '2026-01-02'), seg('c', '2026-01-08'), seg('x', '2026-01-10', 12, 'overtime')];
  const leave = [lv('b', '2026-01-05', 24)];

  it('none: leave never counts; only worked hours cross the threshold', () => {
    const r = run(rules({ leaveOvertime: { VAC: { mode: 'none' } } }), work, { leave });
    // 24 + 24 = 48 worked, then the 12 extra hours are above the threshold.
    expect(line(r, 'OT')).toMatchObject({ hours: 12 });
  });

  it('all: leave counts like work, so scheduled and extra hours go above the threshold', () => {
    const r = run(rules({ leaveOvertime: { VAC: { mode: 'all' } } }), work, { leave });
    expect(line(r, 'OT')).toMatchObject({ hours: 36, multiplier: 1.5 }); // all of the 2nd shift + 12 extra
  });

  it('scheduled only: scheduled shifts see the leave; extra hours are measured without it', () => {
    const only = rules({ leaveOvertime: { VAC: { mode: 'scheduled_only' } } });
    // Scheduled shift on the 8th: 48 counted before it, so all 24 h are above. Extra: basis 48 without leave → 12 h above.
    expect(line(run(only, work, { leave }), 'OT')).toMatchObject({ hours: 36 });
    // One scheduled shift + leave = 48; the 12 extra hours are measured against 24 worked → none above.
    const short = [seg('a', '2026-01-02'), seg('x', '2026-01-10', 12, 'overtime')];
    expect(line(run(only, short, { leave }), 'OT')).toBeUndefined();
    expect(line(run(rules({ leaveOvertime: { VAC: { mode: 'all' } } }), short, { leave }), 'OT')).toMatchObject({ hours: 12 });
  });

  it('a segment can say it is scheduled, overriding its type', () => {
    const r = run(rules({ leaveOvertime: { VAC: { mode: 'scheduled_only' } } }), [seg('a', '2026-01-02'), { ...seg('x', '2026-01-10', 12, 'overtime'), scheduled: true }], { leave });
    expect(line(r, 'OT')).toMatchObject({ hours: 12 });
  });

  it('without a rule, the leave type flag decides (counts as worked → all)', () => {
    const r = run(rules(), work, { leave: [lv('b', '2026-01-05', 24, 'VAC', { countsAsWorked: true })] });
    expect(line(r, 'OT')).toMatchObject({ hours: 36 });
  });

  it('pays the part of the leave above the threshold at the overtime multiplier under the overtime-portion code', () => {
    const r = run(rules({ leaveOvertime: { VAC: { mode: 'all', overtimePortionCode: 'VACOT' } } }), [seg('a', '2026-01-02', 36)], { leave: [lv('b', '2026-01-05', 24)] });
    expect(line(r, 'VAC')).toMatchObject({ hours: 12, multiplier: 1, amount: 240 });
    expect(line(r, 'VACOT')).toMatchObject({ hours: 12, multiplier: 1.5, amount: 360, source: 'leave' });
    expect(line(r, 'VACOT')!.explain[0]!.message).toContain('above the 48 h threshold');
  });

  it('without an overtime-portion code the whole leave is paid straight', () => {
    const r = run(rules({ leaveOvertime: { VAC: { mode: 'all' } } }), [seg('a', '2026-01-02', 36)], { leave: [lv('b', '2026-01-05', 24)] });
    expect(line(r, 'VAC')).toMatchObject({ hours: 24, multiplier: 1 });
  });
});

describe('comp time', () => {
  const comp = (over: Partial<PayRules['compTime']> = {}) =>
    rules({ workPeriod: { days: 28, anchor: '2026-01-01', threshold: 24, multiplier: 1.5, code: 'OT' }, compTime: { mode: 'always', multiplier: 1, bankKey: 'comp', ...over } });
  const segs = [seg('a', '2026-01-02', 24), seg('b', '2026-01-03', 10)];

  it('accrues at the accrual multiplier (1:1 here)', () => {
    const r = run(comp(), segs);
    expect(r.comp).toMatchObject({ bankKey: 'comp', hours: 10 });
    expect(line(r, 'OT')).toMatchObject({ compensated: true, amount: 0 });
  });

  it('comp time used as leave is paid at the use multiplier', () => {
    const r = run(comp({ useMultiplier: 1.5 }), [], { leave: [lv('u', '2026-01-04', 8, 'CTU', { bankKey: 'comp' })] });
    expect(line(r, 'CTU')).toMatchObject({ hours: 8, multiplier: 1.5, amount: 240 });
    const other = run(comp({ useMultiplier: 1.5 }), [], { leave: [lv('u', '2026-01-04', 8, 'SICK', { bankKey: 'sick' })] });
    expect(line(other, 'SICK')).toMatchObject({ multiplier: 1 });
  });

  it('pays approved payout requests at the use multiplier under the payout code, limited to the balance', () => {
    const r = run(comp({ useMultiplier: 1.5, payoutCode: 'CPO' }), [], {
      compBank: [{ date: '2025-12-01', hours: 30 }],
      compPayouts: [{ id: 'p1', hours: 20 }, { id: 'p2', hours: 20 }],
    });
    expect(line(r, 'CPO')).toMatchObject({ hours: 30, multiplier: 1.5, amount: 900, source: 'comp_payout' });
    expect(r.comp.payouts).toEqual([{ id: 'p1', hours: 20 }, { id: 'p2', hours: 10 }]);
  });

  it('caps the balance: overtime beyond the cap is paid in cash', () => {
    const r = run(comp({ cap: 26 }), segs, { compBank: [{ date: '2025-12-20', hours: 20 }] });
    // Room is 6 h; 10 h earned → 6 h comp, 4 h cash.
    expect(r.comp.hours).toBe(6);
    expect(r.comp.overCapHours).toBe(4);
    expect(r.lines.filter((l) => l.code === 'OT').map((l) => [l.hours, l.compensated, l.amount])).toEqual(expect.arrayContaining([[6, true, 0], [4, false, 120]]));
  });

  it('cap with an accrual multiplier converts room back to hours', () => {
    const r = run(comp({ cap: 15, multiplier: 1.5 }), segs);
    expect(r.comp.hours).toBe(15);
    expect(r.comp.overCapHours).toBe(0);
    const over = run(comp({ cap: 9, multiplier: 1.5 }), segs);
    expect(over.comp.hours).toBe(9); // 6 h × 1.5
    expect(over.comp.overCapHours).toBe(4);
  });

  it('expires lots older than the use-by window, oldest first after uses', () => {
    const lots = compTimeLots([
      { date: '2025-06-01', hours: 10 },
      { date: '2025-09-01', hours: 10 },
      { date: '2025-10-01', hours: -4 },
    ], 180, '2026-01-29');
    // The June lot expires 2025-11-28 with 6 h left (4 were used); the September lot expires 2026-02-28.
    expect(lots.expired).toBe(6);
    expect(lots.lots).toEqual([{ date: '2025-09-01', remaining: 10, expiresOn: '2026-02-28' }]);
    const r = run(comp({ useByDays: 180 }), [], { compBank: [{ date: '2025-06-01', hours: 10 }, { date: '2025-10-01', hours: -4 }] });
    expect(r.comp.expired).toBe(6);
    expect(r.explain.map((e) => e.rule)).toContain('pay.comp_expiry');
  });

  it('an earlier expire entry consumes the expired lot, so nothing expires twice', () => {
    expect(compTimeLots([{ date: '2025-06-01', hours: 10 }, { date: '2025-11-28', hours: -10 }], 180, '2026-01-29').expired).toBe(0);
  });

  it('no use-by window: nothing expires', () => {
    expect(compTimeLots([{ date: '2000-01-01', hours: 10 }], null, '2026-01-01').expired).toBe(0);
  });
});

describe('flat hourly add-ons', () => {
  const base = (adders: PayRules['adders']) => rules({ workPeriod: { days: 28, anchor: '2026-01-01', threshold: 24, multiplier: 1.5, code: 'OT' }, adders });

  it('pays dollars per hour on top, for every matching hour', () => {
    const r = run(base([{ key: 'fto', label: 'Field training officer', code: 'FTO', amountPerHour: 2, roles: ['fto'], includeInOvertimeRate: false }]),
      [seg('a', '2026-01-02', 12)], { member: { roles: ['fto'] } });
    expect(line(r, 'FTO')).toMatchObject({ hours: 12, rate: 2, amount: 24, source: 'adder', multiplier: 1 });
    expect(r.totalHours).toBe(12); // add-on hours are not extra paid hours
  });

  it('skips members without the rank', () => {
    const adders: PayRules['adders'] = [{ key: 'a', label: 'Officer', code: 'OFF', amountPerHour: 1, ranks: ['lt'], includeInOvertimeRate: false }];
    expect(line(run(base(adders), [seg('a', '2026-01-02', 12)], { member: { rankKey: 'ff' } }), 'OFF')).toBeUndefined();
    expect(line(run(base(adders), [seg('a', '2026-01-02', 12)], { member: { rankKey: 'lt' } }), 'OFF')).toMatchObject({ amount: 12 });
  });

  it('needs the minimum consecutive hours on the shift type', () => {
    const adders: PayRules['adders'] = [{ key: 'act', label: 'Acting officer', code: 'ACTP', amountPerHour: 2, workTypes: ['acting'], minConsecutiveHours: 6, includeInOvertimeRate: false }];
    expect(line(run(base(adders), [seg('a', '2026-01-02', 5, 'acting')]), 'ACTP')).toBeUndefined();
    expect(line(run(base(adders), [seg('a', '2026-01-02', 8, 'acting')]), 'ACTP')).toMatchObject({ hours: 8, amount: 16 });
    expect(line(run(base(adders), [seg('a', '2026-01-02', 8, 'regular')]), 'ACTP')).toBeUndefined();
  });

  it('included in the overtime rate: overtime hours pay the add-on at the overtime multiplier', () => {
    const mk = (inc: boolean) => base([{ key: 'edu', label: 'Educator', code: 'EDU', amountPerHour: 1.5, includeInOvertimeRate: inc }]);
    const inc = run(mk(true), [seg('a', '2026-01-02', 30)]);
    expect(inc.lines.filter((l) => l.code === 'EDU').map((l) => [l.hours, l.multiplier, l.amount])).toEqual([[24, 1, 36], [6, 1.5, 13.5]]);
    const exc = run(mk(false), [seg('a', '2026-01-02', 30)]);
    expect(exc.lines.filter((l) => l.code === 'EDU').map((l) => [l.hours, l.multiplier, l.amount])).toEqual([[30, 1, 45]]);
  });

  it('add-ons are paid even when the member has no hourly rate', () => {
    const r = run(base([{ key: 'i', label: 'Instructor', code: 'INS', amountPerHour: 3, workTypes: ['training'], includeInOvertimeRate: false }]),
      [seg('a', '2026-01-02', 4, 'training')], { hourlyRate: null });
    expect(line(r, 'INS')).toMatchObject({ amount: 12 });
    expect(line(r, 'REG')).toMatchObject({ amount: null });
  });
});

describe('annual supplements per credential', () => {
  const sup: PayRules['supplements'] = [{ key: 'cc', label: 'Critical care', code: 'CCS', credentialType: 'critical_care', amountPerYear: 390, installments: 26 }];
  it('pays one installment per pay period to holders', () => {
    const r = run(rules({ supplements: sup }), [], { member: { credentialTypes: ['critical_care'] } });
    expect(line(r, 'CCS')).toMatchObject({ amount: 15, hours: 0, source: 'supplement' });
    expect(r.totalAmount).toBe(15);
  });
  it('nothing for members without the credential', () => {
    expect(run(rules({ supplements: sup }), [], { member: { credentialTypes: ['emt'] } }).lines).toEqual([]);
  });
});

describe('holidays', () => {
  const policy = (over: Partial<NonNullable<PayRules['holidays']>> = {}): PayRules['holidays'] => ({
    payCode: 'HOL', defaultElection: 'comp', compFactor: 0.5, electionWindow: { kind: 'pay_period' }, ...over,
  });
  const hol = [{ key: 'new_year', label: 'New Year', date: '2026-01-01', observed: '2026-01-01', hours: 8 }];
  const P = { start: '2026-01-01', endExclusive: '2026-01-15' };

  it('the default election applies without an election (comp at the conversion factor)', () => {
    const r = run(rules({ holidays: policy() }), [], { period: P, holidays: hol });
    expect(r.comp.hours).toBe(4);
    expect(line(r, 'HOL')).toMatchObject({ hours: 8, compensated: true, source: 'holiday' });
  });

  it('a timely election to take pay pays the holiday hours straight', () => {
    const r = run(rules({ holidays: policy() }), [], { period: P, holidays: hol, holidayElections: [{ holidayKey: 'new_year', date: '2026-01-01', choice: 'pay', madeOn: '2026-01-10' }] });
    expect(line(r, 'HOL')).toMatchObject({ hours: 8, compensated: false, amount: 160 });
    expect(r.comp.hours).toBe(0);
  });

  it('an election after the window is ignored (the pay period here)', () => {
    const r = run(rules({ holidays: policy() }), [], { period: P, holidays: hol, holidayElections: [{ holidayKey: 'new_year', date: '2026-01-01', choice: 'pay', madeOn: '2026-01-15' }] });
    expect(line(r, 'HOL')).toMatchObject({ compensated: true });
    expect(line(r, 'HOL')!.explain[0]!.message).toContain('after 2026-01-14');
  });

  it('a window in days counts from the observed date; the latest valid election wins', () => {
    const r = run(rules({ holidays: policy({ electionWindow: { kind: 'days', days: 3 } }) }), [], {
      period: P, holidays: hol,
      holidayElections: [
        { holidayKey: 'new_year', date: '2026-01-01', choice: 'pay', madeOn: '2026-01-02' },
        { holidayKey: 'new_year', date: '2026-01-01', choice: 'comp', madeOn: '2026-01-04' },
        { holidayKey: 'new_year', date: '2026-01-01', choice: 'pay', madeOn: '2026-01-05' },
      ],
    });
    expect(line(r, 'HOL')).toMatchObject({ compensated: true });
  });

  it('only holidays observed in the period, and none without a policy', () => {
    expect(run(rules({ holidays: policy() }), [], { period: { start: '2026-01-02', endExclusive: '2026-01-15' }, holidays: hol }).lines).toEqual([]);
    expect(run(rules(), [], { period: P, holidays: hol }).lines).toEqual([]);
  });

  it('comp without a comp bank falls back to pay', () => {
    const r = run(rules({ holidays: policy(), compTime: { mode: 'never', multiplier: 1, bankKey: null } }), [], { period: P, holidays: hol });
    expect(line(r, 'HOL')).toMatchObject({ compensated: false, amount: 160 });
  });

  it('holiday comp respects the comp cap (the rest is paid)', () => {
    const r = run(rules({ holidays: policy(), compTime: { mode: 'never', multiplier: 1, bankKey: 'comp', cap: 2 } }), [], { period: P, holidays: hol });
    expect(r.comp.hours).toBe(2);
    expect(r.lines.filter((l) => l.code === 'HOL').map((l) => [l.hours, l.compensated])).toEqual(expect.arrayContaining([[4, true], [4, false]]));
  });
});
