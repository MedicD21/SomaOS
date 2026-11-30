import { Temporal } from 'temporal-polyfill';
import type { Explain } from './explain';
import { expandPattern, type ShiftPattern } from './pattern';
import { addDays, localPlusHoursToInstant, localToInstant, type IsoDate } from './time';

/**
 * Daily schedule building blocks: the operational day, split seats (a seat's shift cut into pieces
 * such as 06–12 / 12–06), which pieces of a seat are covered or "Open", and partial open-shift claims.
 * Nothing here is specific to one department: day starts, split points and claim limits are configuration.
 */

/** A way to split a seat's shift: `breaks` are hours after the shift start (e.g. [6] = 06–12 / 12–06 for a 06:00 start). */
export type SeatSplit = { label: string; breaks: number[] };

export type Span = { start: Date; end: Date };

/** The instant `hours` wall-clock hours after `instant` in `tz` (06:00 + 12 h is 18:00 even across DST). */
export function addWallHours(instant: Date, hours: number, tz: string): Date {
  const local = Temporal.Instant.fromEpochMilliseconds(instant.getTime()).toZonedDateTimeISO(tz).toPlainDateTime();
  const minutes = Math.round(hours * 60);
  return new Date(local.add({ minutes }).toZonedDateTime(tz, { disambiguation: 'compatible' }).epochMilliseconds);
}

/** The operational day for `date`: from `dayStart` (HH:MM local) to the same wall-clock time the next day. */
export function operationalWindow(date: IsoDate, dayStart: string, tz: string): Span {
  return { start: localToInstant(date, dayStart, tz), end: localPlusHoursToInstant(date, dayStart, 24, tz) };
}

/** A shift cut at each break (hours after its start); breaks outside (0, length) are ignored. */
export function splitPieces(start: Date, end: Date, breaks: number[], tz: string): Span[] {
  const cuts = [...new Set(breaks)]
    .sort((a, b) => a - b)
    .map((h) => addWallHours(start, h, tz))
    .filter((d) => d.getTime() > start.getTime() && d.getTime() < end.getTime());
  const points = [start, ...cuts, end];
  return points.slice(0, -1).map((s, i) => ({ start: s, end: points[i + 1]! }));
}

/** Every instant a claim may start or end on: the span's ends and each split option's break points. */
export function pieceBoundaries(start: Date, end: Date, splits: SeatSplit[], tz: string): Date[] {
  const ms = new Set<number>([start.getTime(), end.getTime()]);
  for (const s of splits) for (const p of splitPieces(start, end, s.breaks, tz)) ms.add(p.start.getTime()).add(p.end.getTime());
  return [...ms].sort((a, b) => a - b).map((t) => new Date(t));
}

export type CoverageRow<A extends Span> =
  | { kind: 'assigned'; start: Date; end: Date; assignment: A }
  | { kind: 'open'; start: Date; end: Date };

/**
 * One seat over a window: each assignment (with its real times) in start order, and an Open row for
 * every stretch of the window that no assignment covers. Assignments are expected not to overlap
 * (the database excludes overlapping scheduled shifts on one seat).
 */
export function seatCoverage<A extends Span>(window: Span, assignments: A[]): CoverageRow<A>[] {
  const ws = window.start.getTime();
  const we = window.end.getTime();
  const sorted = assignments
    .filter((a) => a.start.getTime() < we && a.end.getTime() > ws)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const rows: CoverageRow<A>[] = [];
  let cursor = ws;
  for (const a of sorted) {
    if (a.start.getTime() > cursor) rows.push({ kind: 'open', start: new Date(cursor), end: a.start });
    rows.push({ kind: 'assigned', start: a.start, end: a.end, assignment: a });
    cursor = Math.max(cursor, a.end.getTime());
  }
  if (cursor < we) rows.push({ kind: 'open', start: cursor === ws ? window.start : new Date(cursor), end: window.end });
  return rows;
}

const hoursOf = (s: Span): number => Math.round(((s.end.getTime() - s.start.getTime()) / 3.6e6) * 100) / 100;

/**
 * Checks a claim on part of an open shift: inside it, on split points, and no longer than the
 * claimant's employment type allows (`maxHours` null = no limit). Empty result = allowed.
 */
export function checkPartialClaim(input: {
  open: Span;
  piece: Span;
  boundaries: Date[];
  maxHours: number | null;
  employmentLabel?: string;
}): Explain[] {
  const { open, piece } = input;
  const out: Explain[] = [];
  if (!(piece.start.getTime() < piece.end.getTime())) {
    return [{ rule: 'claim.invalid_range', message: 'The end must be after the start.' }];
  }
  if (piece.start.getTime() < open.start.getTime() || piece.end.getTime() > open.end.getTime()) {
    out.push({ rule: 'claim.outside_open_shift', message: 'Choose a piece inside the open shift.' });
  }
  const on = new Set(input.boundaries.map((d) => d.getTime()));
  if (out.length === 0 && (!on.has(piece.start.getTime()) || !on.has(piece.end.getTime()))) {
    out.push({ rule: 'claim.not_on_split', message: 'A piece must start and end on one of the seat’s split times.' });
  }
  const hours = hoursOf(piece);
  if (input.maxHours !== null && hours > input.maxHours) {
    out.push({
      rule: 'claim.too_long',
      message: `${input.employmentLabel ? `${input.employmentLabel} members may` : 'You may'} claim at most ${input.maxHours} h of an open shift; this piece is ${hours} h.`,
      data: { maxHours: input.maxHours, hours },
    });
  }
  return out;
}

/** Platoon keys whose shift starts on `date` under the pattern (the label printed on each calendar day). */
export function platoonsOn(p: ShiftPattern, date: IsoDate, tz: string): string[] {
  return Object.keys(p.platoons).filter((k) => expandPattern(p, k, date, addDays(date, 1), tz).length > 0);
}
