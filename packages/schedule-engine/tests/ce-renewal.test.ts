import { describe, expect, it } from 'vitest';
import { ceRenewalStatus, ceRulesComplete, ceRulesProblems, pickCeProfileVersion, type CeCredit, type CeRules } from '../src/ce-renewal';

// Example figures only (test data, not a verified registry or state requirement).
const RULES: CeRules = {
  totalHours: 20,
  components: [
    { key: 'core', label: 'Core', hours: 10, topics: [{ key: 'airway', label: 'Airway', hours: 2 }, { key: 'cardio', label: 'Cardio', hours: 2 }] },
    { key: 'local', label: 'Local', hours: 5 },
    { key: 'elective', label: 'Elective', hours: 5 },
  ],
  overflow: 'elective',
};
const WINDOW = { start: '2025-04-01', end: '2027-03-31' };

let n = 0;
const credit = (over: Partial<CeCredit> = {}): CeCredit => ({
  id: `c${String(++n).padStart(3, '0')}`,
  kind: 'class',
  date: '2026-01-10',
  title: 'Class',
  hours: 2,
  format: 'F1',
  mapping: [{ component: 'core', topic: null, hours: null }],
  ...over,
});
const run = (credits: CeCredit[], over: Partial<Parameters<typeof ceRenewalStatus>[0]> = {}) =>
  ceRenewalStatus({ rules: RULES, window: WINDOW, credits, today: '2026-06-01', ...over });
const comp = (r: ReturnType<typeof run>, key: string) => r.components.find((c) => c.key === key)!;

describe('ceRenewalStatus: allocation', () => {
  it('puts a class into the component and topic its course maps to', () => {
    const r = run([credit({ hours: 3, mapping: [{ component: 'core', topic: 'cardio', hours: null }] })]);
    expect(comp(r, 'core').earned).toBe(3);
    expect(comp(r, 'core').topics.find((t) => t.key === 'cardio')).toMatchObject({ earned: 3, met: true, remaining: 0 });
    expect(r.total).toMatchObject({ earned: 3, required: 20, remaining: 17 });
    expect(r.credits[0]!.lines).toEqual([{ creditId: r.credits[0]!.credit.id, component: 'core', topic: 'cardio', hours: 3, via: 'mapping' }]);
  });

  it('splits one class across several mapping lines and never uses more hours than were earned', () => {
    const c = credit({ hours: 3, mapping: [{ component: 'core', topic: 'airway', hours: 2 }, { component: 'local', topic: null, hours: 2 }] });
    const r = run([c]);
    expect(comp(r, 'core').earned).toBe(2);
    expect(comp(r, 'local').earned).toBe(1); // only 1 h left after the first line
    expect(r.credits[0]!.counted).toBe(3);
  });

  it('a partial mapping leaves the rest uncounted with a reason', () => {
    const r = run([credit({ hours: 4, mapping: [{ component: 'local', topic: null, hours: 1 }] })]);
    expect(r.credits[0]!.notCounted).toEqual([{ creditId: r.credits[0]!.credit.id, hours: 3, reason: 'Only part of this class carries CE credit' }]);
  });

  it('a class with no mapping does not count', () => {
    const r = run([credit({ mapping: [] })]);
    expect(r.total.earned).toBe(0);
    expect(r.credits[0]!.notCounted[0]!.reason).toMatch(/no CE credit/);
  });

  it('moves surplus beyond a component minimum into the overflow component, newest untopiced hours first', () => {
    const early = credit({ date: '2025-05-01', hours: 8, mapping: [{ component: 'core', topic: 'airway', hours: null }] });
    const late = credit({ date: '2026-05-01', hours: 6 });
    const r = run([late, early]);
    expect(comp(r, 'core').earned).toBe(10);
    expect(comp(r, 'elective').earned).toBe(4);
    expect(comp(r, 'core').topics.find((t) => t.key === 'airway')!.earned).toBe(8); // topic hours were kept
    const lateRes = r.credits.find((x) => x.credit.id === late.id)!;
    expect(lateRes.lines).toEqual([
      { creditId: late.id, component: 'core', topic: null, hours: 2, via: 'mapping' },
      { creditId: late.id, component: 'elective', topic: null, hours: 4, via: 'overflow', from: 'core' },
    ]);
    expect(r.explain.some((e) => e.rule === 'ce.overflow')).toBe(true);
  });

  it('a component the profile does not have goes to overflow, or is not counted without one', () => {
    const c = credit({ mapping: [{ component: 'state_only', topic: null, hours: null }] });
    expect(comp(run([c]), 'elective').earned).toBe(2);
    const noOverflow = ceRenewalStatus({ rules: { ...RULES, overflow: null }, window: WINDOW, credits: [c], today: '2026-06-01' });
    expect(noOverflow.total.earned).toBe(0);
    expect(noOverflow.credits[0]!.notCounted[0]!.reason).toMatch(/not part of this profile/);
  });

  it('applies a per-format cap in date order', () => {
    const rules: CeRules = { ...RULES, caps: [{ format: 'F3', maxHours: 3 }] };
    const a = credit({ date: '2025-06-01', hours: 2, format: 'F3', mapping: [{ component: 'local', topic: null, hours: null }] });
    const b = credit({ date: '2025-07-01', hours: 2, format: 'F3', mapping: [{ component: 'local', topic: null, hours: null }] });
    const r = ceRenewalStatus({ rules, window: WINDOW, credits: [b, a], today: '2026-06-01' });
    expect(comp(r, 'local').earned).toBe(3);
    expect(r.credits.find((x) => x.credit.id === b.id)!.notCounted[0]).toMatchObject({ hours: 1, reason: 'Over the F3 limit for this profile' });
  });

  it('counts the same class in two profiles (each profile allocates on its own)', () => {
    const c = credit({ hours: 4 });
    const other: CeRules = { totalHours: 10, components: [{ key: 'core', label: 'Core', hours: 10 }] };
    expect(run([c]).total.earned).toBe(4);
    expect(ceRenewalStatus({ rules: other, window: WINDOW, credits: [c], today: '2026-06-01' }).total.earned).toBe(4);
  });

  it('an excluded credit counts nowhere and says why; an override maps it elsewhere', () => {
    const r = run([credit({ excludedReason: 'Duplicate of an outside certificate' })]);
    expect(r.total.earned).toBe(0);
    expect(r.credits[0]!.notCounted[0]!.reason).toMatch(/Excluded by an administrator: Duplicate/);
    const o = run([credit({ overridden: true, mapping: [{ component: 'local', topic: null, hours: null }] })]);
    expect(o.credits[0]!.lines[0]).toMatchObject({ component: 'local', via: 'override' });
  });

  it('result is the same whatever order the credits arrive in', () => {
    const cs = [credit({ date: '2026-02-01', hours: 7 }), credit({ date: '2025-12-01', hours: 6 }), credit({ date: '2026-02-01', hours: 1 })];
    expect(run([...cs].reverse()).components).toEqual(run(cs).components);
  });
});

describe('ceRenewalStatus: window', () => {
  it('counts both ends of the window and nothing outside it', () => {
    const r = run([credit({ date: '2025-04-01' }), credit({ date: '2027-03-31' }), credit({ date: '2025-03-31' }), credit({ date: '2027-04-01' })]);
    expect(r.total.earned).toBe(4);
    expect(r.credits.filter((c) => !c.inWindow)).toHaveLength(2);
  });

  it('a renewed credential starts a fresh window (old hours do not carry forward)', () => {
    const old = credit({ date: '2026-12-01', hours: 20 });
    const r = run([old], { window: { start: '2027-04-01', end: '2029-03-31' }, today: '2027-05-01' });
    expect(r.total.earned).toBe(0);
    expect(r.credits[0]!.notCounted[0]!.reason).toMatch(/Outside this renewal window/);
  });

  it('a credential that never expires has no days to expiry and is never due soon', () => {
    const r = run([], { window: { start: '2025-01-01', end: null } });
    expect(r.daysToExpiry).toBeNull();
    expect(r.status).toBe('on_track');
  });
});

describe('ceRenewalStatus: status', () => {
  const full = () => [
    credit({ hours: 2, mapping: [{ component: 'core', topic: 'airway', hours: null }] }),
    credit({ hours: 2, mapping: [{ component: 'core', topic: 'cardio', hours: null }] }),
    credit({ hours: 6 }),
    credit({ hours: 5, mapping: [{ component: 'local', topic: null, hours: null }] }),
    credit({ hours: 5, mapping: [{ component: 'elective', topic: null, hours: null }] }),
  ];

  it('met when the total, every component and every topic are met', () => {
    const r = run(full());
    expect(r.status).toBe('met');
    expect(r.total).toMatchObject({ earned: 20, remaining: 0, met: true });
  });

  it('not met when a topic minimum is short even if hours are enough', () => {
    const cs = full();
    cs[1] = credit({ hours: 2 }); // cardio becomes untopiced core
    const r = run(cs);
    expect(r.total.earned).toBe(20);
    expect(r.status).not.toBe('met');
    expect(comp(r, 'core').topics.find((t) => t.key === 'cardio')!.remaining).toBe(2);
  });

  it('due soon near the end, at risk when booked classes cannot cover it, lapsed after expiry', () => {
    expect(run([], { today: '2027-01-15' }).status).toBe('due_soon');
    expect(run([], { today: '2026-12-01', plannedHours: 4 }).status).toBe('at_risk');
    expect(run([], { today: '2026-12-01', plannedHours: 40 }).status).toBe('on_track');
    expect(run([], { today: '2027-04-01' }).status).toBe('lapsed');
    expect(run([], { today: '2027-03-31' }).daysToExpiry).toBe(0);
  });

  it('blank figures mark the result unverified and never report it as met', () => {
    const rules: CeRules = { totalHours: null, components: [{ key: 'core', label: 'Core', hours: null }] };
    const r = ceRenewalStatus({ rules, window: WINDOW, credits: [credit({ hours: 50 })], today: '2026-06-01' });
    expect(r.unverified).toBe(true);
    expect(r.status).toBe('on_track');
    expect(r.total.earned).toBe(50);
  });
});

describe('profile rules helpers', () => {
  it('ceRulesComplete and ceRulesProblems', () => {
    expect(ceRulesComplete(RULES)).toBe(true);
    expect(ceRulesComplete({ ...RULES, caps: [{ format: 'F3', maxHours: null }] })).toBe(false);
    expect(ceRulesProblems(RULES)).toEqual([]);
    expect(ceRulesProblems({ totalHours: 5, components: [{ key: 'a', label: 'A', hours: 4, topics: [{ key: 't', label: 'T', hours: 5 }] }, { key: 'a', label: 'A', hours: 4 }], overflow: 'x' })).toEqual([
      'A: topic minimums add up to more than the component\'s 4 h',
      'Component A is listed twice',
      'The overflow component is not one of the components',
      'Components add up to 8 h, more than the 5 h total',
    ]);
  });

  it('pickCeProfileVersion prefers the approved version in effect, then earlier approved, then the newest draft', () => {
    const v = (version: number, status: 'draft' | 'approved', from: string | null, to: string | null = null) => ({ id: `v${version}`, version, status, effectiveFrom: from, effectiveTo: to });
    const versions = [v(1, 'approved', '2020-01-01', '2025-03-31'), v(2, 'approved', '2025-04-01'), v(3, 'draft', null)];
    expect(pickCeProfileVersion(versions, '2024-06-01')!.id).toBe('v1');
    expect(pickCeProfileVersion(versions, '2027-03-31')!.id).toBe('v2');
    expect(pickCeProfileVersion([v(1, 'approved', '2030-01-01')], '2027-03-31')!.id).toBe('v1');
    expect(pickCeProfileVersion([v(1, 'draft', null), v(2, 'draft', null)], '2027-03-31')!.id).toBe('v2');
    expect(pickCeProfileVersion([], '2027-03-31')).toBeNull();
  });
});
