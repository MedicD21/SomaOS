import { Temporal } from 'temporal-polyfill';
import type { IsoDate } from './time';

/**
 * Holiday calendar. A department lists its holidays as rules (a fixed date, the nth weekday of a
 * month, or one explicit date) plus how a weekend date is observed. Pure: no department's holidays
 * are built in.
 */

/** ISO weekday: 1 = Monday ... 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type HolidayDateRule =
  /** Same month and day every year (e.g. 7/4). A date that does not exist that year (2/29) is skipped. */
  | { kind: 'fixed'; month: number; day: number }
  /** The nth weekday of a month (nth 1–5, or -1 for the last). A 5th that does not exist is skipped. */
  | { kind: 'nth_weekday'; month: number; weekday: IsoWeekday; nth: number }
  /** One specific date (a one-off, or a holiday whose date is announced each year). */
  | { kind: 'explicit'; date: IsoDate };

/**
 * When the date falls on a weekend:
 * - none: observed on the date itself
 * - nearest_weekday: Saturday → Friday before, Sunday → Monday after
 * - next_weekday: Saturday or Sunday → the Monday after
 * - previous_weekday: Saturday or Sunday → the Friday before
 */
export type ObservedRule = 'none' | 'nearest_weekday' | 'next_weekday' | 'previous_weekday';

export const OBSERVED_RULES: readonly ObservedRule[] = ['none', 'nearest_weekday', 'next_weekday', 'previous_weekday'];

export type HolidayDefinition = {
  key: string;
  label: string;
  rule: HolidayDateRule;
  observed: ObservedRule;
  /** Holiday hours credited for it (pay, or the base for comp). */
  hours: number;
};

/** One holiday as it falls: the actual date and the observed date (where pay and elections attach). */
export type HolidayOccurrence = { key: string; label: string; date: IsoDate; observed: IsoDate; hours: number };

function nthWeekday(year: number, month: number, weekday: number, nth: number): Temporal.PlainDate | null {
  if (nth === -1) {
    const last = Temporal.PlainDate.from({ year, month, day: 1 }).add({ months: 1 }).subtract({ days: 1 });
    return last.subtract({ days: (last.dayOfWeek - weekday + 7) % 7 });
  }
  const first = Temporal.PlainDate.from({ year, month, day: 1 });
  const d = first.add({ days: (weekday - first.dayOfWeek + 7) % 7 + (nth - 1) * 7 });
  return d.month === month ? d : null;
}

/** The actual date of a rule in a calendar year, or null when it does not occur that year. */
export function holidayDate(rule: HolidayDateRule, year: number): IsoDate | null {
  switch (rule.kind) {
    case 'fixed': {
      try {
        return Temporal.PlainDate.from({ year, month: rule.month, day: rule.day }, { overflow: 'reject' }).toString();
      } catch {
        return null;
      }
    }
    case 'nth_weekday':
      return nthWeekday(year, rule.month, rule.weekday, rule.nth)?.toString() ?? null;
    case 'explicit':
      return Temporal.PlainDate.from(rule.date).year === year ? rule.date : null;
  }
}

/** The observed date for an actual date under a weekend rule. */
export function observedDate(date: IsoDate, rule: ObservedRule): IsoDate {
  const d = Temporal.PlainDate.from(date);
  const dow = d.dayOfWeek;
  if (rule === 'none' || dow < 6) return date;
  if (rule === 'nearest_weekday') return (dow === 6 ? d.subtract({ days: 1 }) : d.add({ days: 1 })).toString();
  if (rule === 'next_weekday') return d.add({ days: 8 - dow }).toString();
  return d.subtract({ days: dow - 5 }).toString();
}

/** Every holiday whose OBSERVED date is in [start, endExclusive), in date order. */
export function holidaysBetween(defs: readonly HolidayDefinition[], start: IsoDate, endExclusive: IsoDate): HolidayOccurrence[] {
  const y0 = Temporal.PlainDate.from(start).year - 1;
  const y1 = Temporal.PlainDate.from(endExclusive).year + 1;
  const out: HolidayOccurrence[] = [];
  for (const def of defs) {
    for (let y = y0; y <= y1; y++) {
      const date = holidayDate(def.rule, y);
      if (!date) continue;
      const observed = observedDate(date, def.observed);
      if (observed >= start && observed < endExclusive) out.push({ key: def.key, label: def.label, date, observed, hours: def.hours });
    }
  }
  return out.sort((a, b) => (a.observed === b.observed ? (a.key < b.key ? -1 : 1) : a.observed < b.observed ? -1 : 1));
}

/** Plain-English description of a rule ("the 4th Thursday of November, observed on the nearest weekday"). */
export function describeHolidayRule(rule: HolidayDateRule, observed: ObservedRule): string {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const ord = ['', '1st', '2nd', '3rd', '4th', '5th'];
  const base =
    rule.kind === 'fixed'
      ? `${months[rule.month - 1]} ${rule.day} every year`
      : rule.kind === 'nth_weekday'
        ? `the ${rule.nth === -1 ? 'last' : ord[rule.nth]} ${days[rule.weekday - 1]} of ${months[rule.month - 1]}`
        : `${rule.date} only`;
  const obs = {
    none: '',
    nearest_weekday: '; on a weekend it is observed on the nearest weekday (Saturday → Friday, Sunday → Monday)',
    next_weekday: '; on a weekend it is observed the following Monday',
    previous_weekday: '; on a weekend it is observed the Friday before',
  }[observed];
  return `${base}${obs}`;
}
