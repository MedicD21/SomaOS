import { describe, expect, it } from 'vitest';
import { IMPORT_TARGETS, importTarget, mappingProblems, normalizeDate, suggestMapping, validateRows } from '../src';
import type { ImportTarget } from '../src';

const t = (key: string): ImportTarget => importTarget(key)!;
const RANK = '11111111-1111-4111-8111-111111111111';
const TYPE = '22222222-2222-4222-8222-222222222222';
const CAT = '33333333-3333-4333-8333-333333333333';

const memberRefs = { ranks: new Map([['captain', RANK]]) } as never;
const credRefs = { types: new Map([['emt', TYPE], ['emt basic', TYPE]]) } as never;
const courseRefs = { categories: new Map([['ems', CAT]]), credentialTypes: new Map([['emt', TYPE]]) } as never;

describe('registry', () => {
  it('has the four targets with unique keys, permissions and matchable fields', () => {
    expect(IMPORT_TARGETS.map((x) => x.key)).toEqual(['members', 'credentials', 'training_courses', 'inventory_items']);
    for (const target of IMPORT_TARGETS) {
      expect(target.permission).toMatch(/\./);
      const keys = target.fields.map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of target.matchAnyOf ?? []) expect(keys).toContain(k);
    }
    expect(importTarget('nope')).toBeNull();
  });
});

describe('suggestMapping / mappingProblems', () => {
  it('suggests fields by header name, ignoring case and punctuation, using each field once', () => {
    const headers = ['First Name', 'LAST', 'Employee #', 'E-mail', 'Badge', 'Shoe size'];
    expect(suggestMapping(t('members'), headers)).toEqual({
      'First Name': 'firstName', LAST: 'lastName', 'Employee #': 'employeeNumber', 'E-mail': 'email', Badge: '', 'Shoe size': '',
    });
  });

  it('reports missing required fields, a field used twice, no match key and unknown columns', () => {
    const target = t('members');
    expect(mappingProblems(target, ['a', 'b'], { a: 'firstName', b: 'firstName' })).toEqual([
      'First name is chosen for 2 columns. Choose it for one column only.',
      'Choose the column that holds Last name.',
      'Choose a column for Employee number or Email, so existing records can be found.',
    ]);
    expect(mappingProblems(target, ['a'], { zz: 'email' })[0]).toBe('The column "zz" is not in the file.');
    expect(mappingProblems(target, ['f', 'l', 'e'], { f: 'firstName', l: 'lastName', e: 'email' })).toEqual([]);
  });
});

describe('normalizeDate', () => {
  it('accepts ISO and US dates and leaves anything else for the schema to reject', () => {
    expect(normalizeDate('2024-03-01')).toBe('2024-03-01');
    expect(normalizeDate('3/1/2024')).toBe('2024-03-01');
    expect(normalizeDate('2024/3/1')).toBe('2024-03-01');
    expect(normalizeDate('2/30/2024')).toBe('2/30/2024');
    expect(normalizeDate('3/1/24')).toBe('3/1/24');
  });
});

describe('members validation', () => {
  const headers = ['First', 'Last', 'Emp', 'Email', 'Rank', 'Type', 'Hired'];
  const mapping = { First: 'firstName', Last: 'lastName', Emp: 'employeeNumber', Email: 'email', Rank: 'rank', Type: 'employmentType', Hired: 'hireDate' };

  it('uses the member form schema; blank cells are left out so they never erase stored values', () => {
    const [ok] = validateRows(t('members'), headers, [['Ana', 'Diaz', '101', 'ana@x.test', 'Captain', 'Part time', '3/1/2020']], mapping, memberRefs);
    expect(ok).toEqual({
      row: 1, errors: [],
      values: { first_name: 'Ana', last_name: 'Diaz', employee_number: '101', email: 'ana@x.test', rank_id: RANK, employment_type: 'career_part_time', hire_date: '2020-03-01' },
    });
    const [sparse] = validateRows(t('members'), headers, [['Bo', 'Li', '', 'bo@x.test', '', '', '']], mapping, memberRefs);
    expect(sparse!.values).toEqual({ first_name: 'Bo', last_name: 'Li', email: 'bo@x.test' });
  });

  it('reports each bad cell by field', () => {
    const [bad] = validateRows(t('members'), headers, [['', 'Diaz', '101', 'not-an-email', 'Chief', 'Astronaut', '2020-13-01']], mapping, memberRefs);
    const byField = Object.fromEntries(bad!.errors.map((e) => [e.field, e.message]));
    expect(bad!.values).toBeNull();
    expect(byField.rank).toMatch(/No rank called "Chief"/);
    expect(byField.firstName).toBe('Required');
    expect(byField.email).toBe('Not a valid email address');
    expect(byField.employmentType).toBe('Not one of the allowed values');
    expect(byField.hireDate).toBe('Not a real date');
  });

  it('refuses a second row with the same employee number or email', () => {
    const rows = [['A', 'One', '7', '', '', '', ''], ['B', 'Two', '7', '', '', '', ''], ['C', 'Three', '', 'C@x.test', '', '', ''], ['D', 'Four', '', 'c@x.test', '', '', '']];
    const checks = validateRows(t('members'), headers, rows, mapping, memberRefs);
    expect(checks.map((c) => c.errors[0]?.message ?? 'ok')).toEqual(['ok', 'Same employee number 7 as row 1', 'ok', 'Same email c@x.test as row 3']);
  });
});

describe('credentials validation', () => {
  const headers = ['Emp', 'Cert', 'Number', 'Issued'];
  const mapping = { Emp: 'employeeNumber', Cert: 'type', Number: 'number', Issued: 'issuedOn' };
  it('resolves the type by name and needs an issue date', () => {
    const [ok, bad] = validateRows(t('credentials'), headers, [['101', 'EMT Basic', 'E-1', '1/15/2025'], ['101', 'Pilot', '', '']], mapping, credRefs);
    expect(ok!.values).toEqual({ employee_number: '101', type_id: TYPE, number: 'E-1', issued_on: '2025-01-15' });
    expect(Object.fromEntries(bad!.errors.map((e) => [e.field, e.message]))).toEqual({
      type: 'No credential type called "Pilot". Add it under Credential types first.',
      issuedOn: 'Use YYYY-MM-DD',
    });
  });
});

describe('training course validation', () => {
  it('uses the course schema, derives the key from the name and resolves the category', () => {
    const headers = ['Course', 'Category', 'Hours', 'Min %'];
    const mapping = { Course: 'label', Category: 'category', Hours: 'defaultHours', 'Min %': 'minHoursPct' };
    const [ok, bad] = validateRows(t('training_courses'), headers, [['CPR Renewal', 'EMS', '4', '80%'], ['Hose', 'Fire', '0', '']], mapping, courseRefs);
    expect(ok!.values).toEqual({ key: 'cpr_renewal', label: 'CPR Renewal', category_id: CAT, default_hours: 4, min_hours_pct: 80 });
    expect(bad!.errors.map((e) => e.field).sort()).toEqual(['category', 'defaultHours']);
  });
});

describe('inventory item validation', () => {
  it('accepts category words and defaults, and keys duplicates by SKU', () => {
    const headers = ['Item', 'SKU', 'Type', 'UOM'];
    const mapping = { Item: 'name', SKU: 'sku', Type: 'category', UOM: 'unit' };
    const rows = [['Gauze 4x4', 'G-44', 'Medical supplies', 'box'], ['Gloves', '', '', ''], ['Gauze again', 'G-44', '', ''], ['Thing', '', 'Toys', '']];
    const checks = validateRows(t('inventory_items'), headers, rows, mapping, {} as never);
    expect(checks[0]!.values).toEqual({ name: 'Gauze 4x4', sku: 'G-44', category: 'medical', unit: 'box' });
    expect(checks[1]!.values).toEqual({ name: 'Gloves' });
    expect(checks[2]!.errors[0]!.message).toBe('Same sku G-44 as row 1');
    expect(checks[3]!.errors).toEqual([{ field: 'category', message: 'Use medical, station supply, PPE or other' }]);
  });
});
