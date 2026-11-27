import { describe, expect, it } from 'vitest';
import {
  addWallHours,
  checkPartialClaim,
  operationalWindow,
  pieceBoundaries,
  platoonsOn,
  seatCoverage,
  splitPieces,
  type ShiftPattern,
} from '../src/index';

const TZ = 'America/New_York';
const at = (s: string) => new Date(s);

describe('operationalWindow', () => {
  it('runs from the day start to the same wall-clock time the next day', () => {
    const w = operationalWindow('2027-01-05', '06:00', TZ);
    expect(w.start.toISOString()).toBe('2027-01-05T11:00:00.000Z');
    expect(w.end.toISOString()).toBe('2027-01-06T11:00:00.000Z');
  });

  it('is 23 hours long on the spring-forward day', () => {
    const w = operationalWindow('2027-03-13', '06:00', TZ);
    expect((w.end.getTime() - w.start.getTime()) / 3.6e6).toBe(23);
  });
});

describe('splitPieces', () => {
  const start = at('2027-01-05T06:00:00-05:00');
  const end = at('2027-01-06T06:00:00-05:00');

  it('cuts a 24 h seat at each break (hours after the start)', () => {
    const p = splitPieces(start, end, [6], TZ);
    expect(p.map((x) => [x.start.toISOString(), x.end.toISOString()])).toEqual([
      ['2027-01-05T11:00:00.000Z', '2027-01-05T17:00:00.000Z'],
      ['2027-01-05T17:00:00.000Z', '2027-01-06T11:00:00.000Z'],
    ]);
  });

  it('ignores breaks outside the shift and sorts them', () => {
    expect(splitPieces(start, end, [18, 0, 30, 12], TZ)).toHaveLength(3);
  });

  it('uses wall-clock hours, so 06–12 is still 06–12 across a DST change', () => {
    const s = at('2027-03-14T00:00:00-05:00');
    const e = addWallHours(s, 24, TZ);
    const [first] = splitPieces(s, e, [12], TZ);
    expect(first!.end.toISOString()).toBe('2027-03-14T16:00:00.000Z'); // 12:00 EDT
  });
});

describe('seatCoverage', () => {
  const window = { start: at('2027-01-05T06:00:00-05:00'), end: at('2027-01-06T06:00:00-05:00') };

  it('lists each assignment and an Open row for every uncovered piece', () => {
    const rows = seatCoverage(window, [
      { id: 'b', start: at('2027-01-05T18:00:00-05:00'), end: at('2027-01-06T06:00:00-05:00') },
      { id: 'a', start: at('2027-01-05T06:00:00-05:00'), end: at('2027-01-05T12:00:00-05:00') },
    ]);
    expect(rows.map((r) => [r.kind, r.kind === 'assigned' ? r.assignment.id : null, r.start.toISOString(), r.end.toISOString()])).toEqual([
      ['assigned', 'a', '2027-01-05T11:00:00.000Z', '2027-01-05T17:00:00.000Z'],
      ['open', null, '2027-01-05T17:00:00.000Z', '2027-01-05T23:00:00.000Z'],
      ['assigned', 'b', '2027-01-05T23:00:00.000Z', '2027-01-06T11:00:00.000Z'],
    ]);
  });

  it('is one Open row for an empty seat', () => {
    const rows = seatCoverage(window, []);
    expect(rows).toEqual([{ kind: 'open', start: window.start, end: window.end }]);
  });

  it('keeps real times for shifts that run past the window but only counts the gap inside it', () => {
    const rows = seatCoverage(window, [{ id: 'x', start: at('2027-01-05T07:30:00-05:00'), end: at('2027-01-06T07:30:00-05:00') }]);
    expect(rows[0]).toMatchObject({ kind: 'open', end: at('2027-01-05T07:30:00-05:00') });
    expect(rows[1]).toMatchObject({ kind: 'assigned', end: at('2027-01-06T07:30:00-05:00') });
    expect(rows).toHaveLength(2);
  });
});

describe('pieceBoundaries and checkPartialClaim', () => {
  const open = { start: at('2027-01-05T06:00:00-05:00'), end: at('2027-01-06T06:00:00-05:00') };
  const bounds = pieceBoundaries(open.start, open.end, [{ label: 'AM/PM', breaks: [12] }, { label: '6/18', breaks: [6] }], TZ);

  it('collects the start, end and every split point', () => {
    expect(bounds.map((d) => d.toISOString())).toEqual([
      '2027-01-05T11:00:00.000Z',
      '2027-01-05T17:00:00.000Z',
      '2027-01-05T23:00:00.000Z',
      '2027-01-06T11:00:00.000Z',
    ]);
  });

  it('allows a piece that starts and ends on boundaries', () => {
    const r = checkPartialClaim({ open, piece: { start: bounds[0]!, end: bounds[2]! }, boundaries: bounds, maxHours: null });
    expect(r).toEqual([]);
  });

  it('blocks a piece outside the open shift or off the split points', () => {
    const r = checkPartialClaim({ open, piece: { start: at('2027-01-05T07:00:00-05:00'), end: bounds[2]! }, boundaries: bounds, maxHours: null });
    expect(r.map((e) => e.rule)).toEqual(['claim.not_on_split']);
    const out = checkPartialClaim({ open, piece: { start: at('2027-01-05T05:00:00-05:00'), end: bounds[1]! }, boundaries: bounds, maxHours: null });
    expect(out.map((e) => e.rule)).toContain('claim.outside_open_shift');
  });

  it('applies the employment type limit (full-time may not take the whole 24 h)', () => {
    const whole = checkPartialClaim({ open, piece: open, boundaries: bounds, maxHours: 18, employmentLabel: 'Full-time' });
    expect(whole).toEqual([
      { rule: 'claim.too_long', message: 'Full-time members may claim at most 18 h of an open shift; this piece is 24 h.', data: { maxHours: 18, hours: 24 } },
    ]);
    expect(checkPartialClaim({ open, piece: { start: bounds[1]!, end: bounds[3]! }, boundaries: bounds, maxHours: 18 })).toEqual([]);
  });
});

describe('platoonsOn', () => {
  const p: ShiftPattern = { cycle: ['on', 'off', 'off'], shiftStart: '06:00', shiftHours: 24, anchorDate: '2026-11-02', platoons: { u1: 0, u2: 1, u3: 2 } };

  it('names the platoon(s) on duty that day', () => {
    expect(platoonsOn(p, '2026-11-02', TZ)).toEqual(['u1']);
    expect(platoonsOn(p, '2026-11-03', TZ)).toEqual(['u2']);
    expect(platoonsOn(p, '2026-11-07', TZ)).toEqual(['u3']);
  });
});
