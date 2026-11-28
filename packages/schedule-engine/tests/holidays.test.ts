import { describe, expect, it } from 'vitest';
import { describeHolidayRule, holidayDate, holidaysBetween, observedDate, type HolidayDefinition } from '../src/holidays';

describe('holiday date rules', () => {
  it('fixed date, skipped when it does not exist', () => {
    expect(holidayDate({ kind: 'fixed', month: 7, day: 4 }, 2027)).toBe('2027-07-04');
    expect(holidayDate({ kind: 'fixed', month: 2, day: 29 }, 2027)).toBeNull();
    expect(holidayDate({ kind: 'fixed', month: 2, day: 29 }, 2028)).toBe('2028-02-29');
  });
  it('nth weekday and last weekday', () => {
    expect(holidayDate({ kind: 'nth_weekday', month: 11, weekday: 4, nth: 4 }, 2026)).toBe('2026-11-26');
    expect(holidayDate({ kind: 'nth_weekday', month: 1, weekday: 1, nth: 3 }, 2027)).toBe('2027-01-18');
    expect(holidayDate({ kind: 'nth_weekday', month: 5, weekday: 1, nth: -1 }, 2027)).toBe('2027-05-31');
    expect(holidayDate({ kind: 'nth_weekday', month: 2, weekday: 1, nth: 5 }, 2027)).toBeNull();
  });
  it('explicit date only in its own year', () => {
    expect(holidayDate({ kind: 'explicit', date: '2027-09-17' }, 2027)).toBe('2027-09-17');
    expect(holidayDate({ kind: 'explicit', date: '2027-09-17' }, 2028)).toBeNull();
  });
});

describe('observed dates', () => {
  // 2027-07-04 is a Sunday; 2026-07-04 is a Saturday.
  it('nearest weekday: Saturday → Friday, Sunday → Monday', () => {
    expect(observedDate('2026-07-04', 'nearest_weekday')).toBe('2026-07-03');
    expect(observedDate('2027-07-04', 'nearest_weekday')).toBe('2027-07-05');
    expect(observedDate('2026-07-06', 'nearest_weekday')).toBe('2026-07-06');
  });
  it('next and previous weekday', () => {
    expect(observedDate('2026-07-04', 'next_weekday')).toBe('2026-07-06');
    expect(observedDate('2027-07-04', 'previous_weekday')).toBe('2027-07-02');
    expect(observedDate('2026-07-04', 'none')).toBe('2026-07-04');
  });
});

describe('holidaysBetween', () => {
  const defs: HolidayDefinition[] = [
    { key: 'new_year', label: 'New Year', rule: { kind: 'fixed', month: 1, day: 1 }, observed: 'nearest_weekday', hours: 8 },
    { key: 'half', label: 'Half day', rule: { kind: 'fixed', month: 12, day: 24 }, observed: 'none', hours: 4 },
  ];
  it('uses the observed date, which can fall in the previous year', () => {
    // 2028-01-01 is a Saturday → observed Friday 2027-12-31.
    const r = holidaysBetween(defs, '2027-12-20', '2028-01-10');
    expect(r.map((h) => [h.key, h.date, h.observed, h.hours])).toEqual([
      ['half', '2027-12-24', '2027-12-24', 4],
      ['new_year', '2028-01-01', '2027-12-31', 8],
    ]);
  });
  it('describes rules in plain English', () => {
    expect(describeHolidayRule({ kind: 'nth_weekday', month: 11, weekday: 4, nth: 4 }, 'none')).toBe('the 4th Thursday of November');
    expect(describeHolidayRule({ kind: 'fixed', month: 7, day: 4 }, 'nearest_weekday')).toContain('nearest weekday');
  });
});
