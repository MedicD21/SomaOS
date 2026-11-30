import { describe, expect, it } from 'vitest';
import {
  answersFromForm, cabinetTypeSchema, checklistScheduleSchema, checklistTemplateSchema, choiceOf, closeSupplyRequestSchema,
  countLinesFromForm, kitSchema, maintenanceScheduleSchema, parseChecklistItemsJson, uniqueKey, type ChecklistItem,
} from '../src';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const FUEL: ChecklistItem = {
  key: 'fuel', label: 'Fuel', kind: 'choice', required: true,
  options: [
    { key: 'full', label: 'Full', result: 'pass' },
    { key: 'half', label: '1/2', result: 'warn' },
    { key: 'low', label: 'Low', result: 'fail', requires_comment: true },
  ],
};

describe('checklist builder items (JSON)', () => {
  it('accepts choice items with options and drops options from other kinds', () => {
    const r = parseChecklistItemsJson(JSON.stringify([FUEL, { key: 'tires', label: 'Tires', kind: 'pass_fail', required: true }]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0]!.options).toHaveLength(3);
  });

  it('refuses bad option lists, duplicates and empty lists', () => {
    expect(parseChecklistItemsJson(JSON.stringify([{ ...FUEL, options: [FUEL.options![0]] }])).ok).toBe(false);
    expect(parseChecklistItemsJson(JSON.stringify([{ ...FUEL, options: [FUEL.options![0], FUEL.options![0]] }])).ok).toBe(false);
    expect(parseChecklistItemsJson(JSON.stringify([{ ...FUEL, options: [FUEL.options![0], { ...FUEL.options![1], result: 'meh' }] }])).ok).toBe(false);
    expect(parseChecklistItemsJson(JSON.stringify([{ key: 't', label: 'T', kind: 'text', required: true, options: FUEL.options }])).ok).toBe(false);
    expect(parseChecklistItemsJson(JSON.stringify([FUEL, FUEL])).ok).toBe(false);
    expect(parseChecklistItemsJson('[]').ok).toBe(false);
    expect(parseChecklistItemsJson('not json').ok).toBe(false);
  });

  it('the template schema takes the builder JSON or the old text format', () => {
    expect(checklistTemplateSchema.parse({ label: 'Daily', items: JSON.stringify([FUEL]) }).items[0]!.kind).toBe('choice');
    expect(checklistTemplateSchema.parse({ label: 'Daily', items: 'Tires' }).items[0]!.kind).toBe('pass_fail');
  });

  it('makes unique keys that start with a letter', () => {
    expect(uniqueKey('3/4 tank', [])).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(uniqueKey('Full', ['full'])).toBe('full_2');
  });
});

describe('choice answers', () => {
  it('reads the option and comment from the form and finds the chosen option', () => {
    const f = new FormData();
    f.set('answer.fuel', 'low');
    f.set('comment.fuel', 'Captain told');
    const a = answersFromForm([FUEL], f);
    expect(a).toEqual({ fuel: { choice: 'low', comment: 'Captain told' } });
    expect(choiceOf(FUEL, a.fuel)?.option.result).toBe('fail');
    expect(choiceOf(FUEL, 'half')?.option.label).toBe('1/2');
  });
});

describe('inventory depth schemas', () => {
  it('cabinet contents need a PAR above zero and no repeats', () => {
    expect(cabinetTypeSchema.safeParse({ label: 'A', items: JSON.stringify([{ item: U1, par: 0 }]) }).success).toBe(false);
    expect(cabinetTypeSchema.safeParse({ label: 'A', items: JSON.stringify([{ item: U1, par: 1 }, { item: U1, par: 2 }]) }).success).toBe(false);
    expect(cabinetTypeSchema.parse({ label: 'A', items: JSON.stringify([{ item: U1, par: 2 }]) }).items).toEqual([{ item: U1, par: 2 }]);
  });

  it('a kit goes to a unit or a person, not both', () => {
    expect(kitSchema.safeParse({ kitTypeId: U1, assetId: U1, memberId: U2 }).success).toBe(false);
    expect(kitSchema.safeParse({ kitTypeId: U1, assetId: U1, memberId: '' }).success).toBe(true);
  });

  it('count lines need on hand; expiry is a date', () => {
    const f = new FormData();
    f.set(`onHand.${U1}`, '2');
    f.set(`expires.${U1}`, '2027-01-01');
    f.set(`lot.${U1}`, 'L1');
    f.set(`onHand.${U2}`, '');
    const bad = countLinesFromForm([U1, U2], f);
    expect(bad.ok).toBe(false);
    f.set(`onHand.${U2}`, '0');
    expect(countLinesFromForm([U1, U2], f)).toEqual({ ok: true, lines: [{ item: U1, on_hand: 2, expires_on: '2027-01-01', lot: 'L1' }, { item: U2, on_hand: 0 }] });
  });

  it('weekly schedules need a weekday; maintenance needs an interval or a real date', () => {
    expect(checklistScheduleSchema.safeParse({ templateKey: 'daily', assetTypeId: U1, frequency: 'weekly', weekday: '' }).success).toBe(false);
    expect(checklistScheduleSchema.parse({ templateKey: 'daily', assetTypeId: U1, frequency: 'daily', weekday: '3' }).weekday).toBeNull();
    expect(maintenanceScheduleSchema.safeParse({ assetTypeId: U1, maintenanceTypeId: U2, kind: 'interval', intervalDays: '0' }).success).toBe(false);
    expect(maintenanceScheduleSchema.safeParse({ assetTypeId: U1, maintenanceTypeId: U2, kind: 'annual', month: '2', day: '29' }).success).toBe(false);
    expect(maintenanceScheduleSchema.safeParse({ assetTypeId: U1, maintenanceTypeId: U2, kind: 'annual', month: '6', day: '30' }).success).toBe(true);
  });

  it('cancelling a supply request needs a reason', () => {
    expect(closeSupplyRequestSchema.safeParse({ status: 'cancelled', note: '' }).success).toBe(false);
    expect(closeSupplyRequestSchema.safeParse({ status: 'filled' }).success).toBe(true);
  });
});
