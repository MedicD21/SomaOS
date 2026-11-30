import { describe, expect, it } from 'vitest';
import { ceApproveSchema, ceBucketSchema, ceCourseCreditSchema, ceOverrideSchema, ceProfileSchema, ceRulesSchema } from '../src';

const uuid = () => crypto.randomUUID();
const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (r.error?.issues ?? []).map((i) => i.message).join(' | ');
const RULES = { totalHours: 20, components: [{ key: 'core', hours: 10, topics: [{ key: 'airway', hours: 2 }] }, { key: 'local', hours: 10 }], caps: [], overflow: 'local' };

describe('CE buckets', () => {
  it('derives a key and needs a kind', () => {
    expect(ceBucketSchema.parse({ label: 'Local / State', kind: 'component', description: '' })).toMatchObject({ key: 'local_state', description: null });
    expect(messages(ceBucketSchema.safeParse({ label: 'X', kind: 'other' }))).toContain('Choose component or topic');
  });
});

describe('CE rules', () => {
  it('accepts blanks as unverified figures and strings from inputs', () => {
    const v = ceRulesSchema.parse({ totalHours: '', components: [{ key: 'core', hours: '12.5' }] });
    expect(v).toEqual({ totalHours: null, components: [{ key: 'core', hours: 12.5, topics: [] }], caps: [], overflow: null });
  });

  it.each([
    ['no components', { ...RULES, components: [] }, 'Add at least one component'],
    ['duplicate component', { ...RULES, components: [RULES.components[0], RULES.components[0]] }, 'listed twice'],
    ['topics over the component', { ...RULES, components: [{ key: 'core', hours: 1, topics: [{ key: 'a', hours: 2 }] }], overflow: null }, 'Topic minimums'],
    ['components over the total', { ...RULES, totalHours: 5 }, 'more than the total'],
    ['unknown overflow', { ...RULES, overflow: 'elsewhere' }, 'Choose one of this profile'],
    ['negative hours', { ...RULES, totalHours: -1 }, 'Use 0 or more'],
    ['bad format code', { ...RULES, caps: [{ format: 'online only', maxHours: 4 }] }, 'Use letters, digits'],
  ])('refuses %s', (_name, rules, message) => {
    expect(messages(ceRulesSchema.safeParse(rules))).toContain(message);
  });
});

describe('CE profile, approval and course credit forms', () => {
  it('reads rules JSON from the form', () => {
    const v = ceProfileSchema.parse({ label: 'State Paramedic', credentialTypeId: uuid(), rules: JSON.stringify(RULES), notes: '' });
    expect(v.key).toBe('state_paramedic');
    expect(v.rules.components).toHaveLength(2);
    expect(ceProfileSchema.safeParse({ label: 'X', credentialTypeId: uuid(), rules: '{bad' }).success).toBe(false);
  });

  it('approval needs a date and a source', () => {
    expect(messages(ceApproveSchema.safeParse({ profileId: uuid(), effectiveFrom: '2026-01-01', source: 'abc' }))).toContain('Say where');
    expect(ceApproveSchema.safeParse({ profileId: uuid(), effectiveFrom: '2026-01-01', source: 'Registry handbook 2026' }).success).toBe(true);
  });

  it('course credit lines: blank hours mean all attended hours', () => {
    const v = ceCourseCreditSchema.parse({ courseId: uuid(), courseNumber: '', deliveryFormat: 'F1', lines: JSON.stringify([{ profileKey: '', component: 'core', topic: '', hours: '' }]) });
    expect(v).toMatchObject({ courseNumber: null, deliveryFormat: 'F1', lines: [{ profileKey: null, component: 'core', topic: null, hours: null }] });
    expect(messages(ceCourseCreditSchema.safeParse({ courseId: uuid(), lines: JSON.stringify([{ component: 'core', hours: 0 }]) }))).toContain('more than 0');
  });
});

describe('CE overrides', () => {
  it('assign needs a component and builds one line; exclude needs only a reason', () => {
    const base = { enrollmentId: uuid(), profileKey: 'medic', reason: 'Counts as local protocol' };
    expect(messages(ceOverrideSchema.safeParse({ ...base, action: 'assign', component: '' }))).toContain('Choose the component');
    expect(ceOverrideSchema.parse({ ...base, action: 'assign', component: 'local', topic: '', hours: '2' }).lines).toEqual([{ profileKey: null, component: 'local', topic: null, hours: 2 }]);
    expect(ceOverrideSchema.parse({ ...base, action: 'exclude' }).lines).toEqual([]);
    expect(messages(ceOverrideSchema.safeParse({ ...base, action: 'exclude', reason: 'no' }))).toContain('at least 5');
  });
});
