import 'server-only';
import type { SeatSplit, ShiftPattern } from '@soma/schedule-engine';
import type { Tx } from '@/server/db';
import { PATTERN_KEY } from './patterns';

/**
 * Schedule structure (migration 20261128000500): schedule groups (units sharing a pattern), the
 * operational day start, open-shift claim limits and seat splits. Reads run as the signed-in user.
 */

export type ScheduleGroup = { id: string; key: string; label: string; patternKey: string; sort: number; status: 'active' | 'archived' };
export type ScheduleSettings = { dayStart: string | null; claimMaxHours: Record<string, number> };

export async function loadScheduleGroups(tx: Tx): Promise<ScheduleGroup[]> {
  const rows = await tx<{ id: string; key: string; label: string; pattern_key: string; sort: number; status: ScheduleGroup['status'] }[]>`
    select id, key, label, pattern_key, sort, status from schedule_groups
    where tenant_id = app.tenant_id() order by status, sort, label`;
  return rows.map((r) => ({ id: r.id, key: r.key, label: r.label, patternKey: r.pattern_key, sort: r.sort, status: r.status }));
}

export async function loadScheduleSettings(tx: Tx): Promise<ScheduleSettings> {
  const [row] = await tx<{ day_start: string | null; claim_max_hours: Record<string, number> }[]>`
    select day_start, claim_max_hours from schedule_settings where tenant_id = app.tenant_id()`;
  return { dayStart: row?.day_start ?? null, claimMaxHours: row?.claim_max_hours ?? {} };
}

/** Pattern key each active unit follows: its schedule group's, else the default. */
export async function unitPatternKeys(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx<{ id: string; pattern_key: string | null }[]>`
    select ou.id, g.pattern_key
    from org_units ou left join schedule_groups g on g.id = ou.schedule_group_id and g.status = 'active'
    where ou.tenant_id = app.tenant_id()`;
  return new Map(rows.map((r) => [r.id, r.pattern_key ?? PATTERN_KEY]));
}

/** Pattern keys that have at least one approved version. */
export async function approvedPatternKeys(tx: Tx): Promise<Set<string>> {
  const rows = await tx<{ key: string }[]>`
    select distinct key from config_versions
    where tenant_id = app.tenant_id() and kind = 'schedule.pattern' and status = 'approved'`;
  return new Set(rows.map((r) => r.key));
}

/** The approved pattern of `key` in force at `at`, falling back to the default pattern. */
export async function patternAt(tx: Tx, key: string, at: Date): Promise<ShiftPattern | null> {
  const [row] = await tx<{ payload: ShiftPattern }[]>`
    select payload from config_versions
    where tenant_id = app.tenant_id() and kind = 'schedule.pattern' and status = 'approved'
      and key = any (${[key, PATTERN_KEY]}::text[]) and effective @> ${at.toISOString()}::timestamptz
    order by (key = ${key}) desc
    limit 1`;
  return row?.payload ?? null;
}

/**
 * The operational day start (HH:MM): the department setting, else the default pattern's start at
 * `at`, else midnight.
 */
export async function dayStartAt(tx: Tx, at: Date): Promise<string> {
  const settings = await loadScheduleSettings(tx);
  if (settings.dayStart) return settings.dayStart;
  return (await patternAt(tx, PATTERN_KEY, at))?.shiftStart ?? '00:00';
}

/** A seat's split options as stored (validated on write by app.set_seat_splits). */
export function parseSplits(raw: unknown): SeatSplit[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is { label: string; breaks: number[] } => typeof s === 'object' && s !== null && typeof (s as SeatSplit).label === 'string' && Array.isArray((s as SeatSplit).breaks))
    .map((s) => ({ label: s.label, breaks: s.breaks.filter((b) => typeof b === 'number') }));
}

/** "06–12 / 12–06" style text for a split option given the shift start (HH:MM). */
export function describeSplit(split: SeatSplit, shiftStart: string, shiftHours: number): string {
  const [h, m] = shiftStart.split(':').map(Number) as [number, number];
  const at = (offset: number) => {
    const total = (h * 60 + m + Math.round(offset * 60)) % (24 * 60);
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const points = [0, ...split.breaks.filter((b) => b > 0 && b < shiftHours), shiftHours];
  return points.slice(0, -1).map((p, i) => `${at(p)}–${at(points[i + 1]!)}`).join(' / ');
}

export type PatternKeyStatus = { key: string; approved: boolean; draftVersion: number | null; shiftStart: string | null; shiftHours: number | null };

/** Every pattern key in use (versions or schedule groups), with whether it is approved and its start time. */
export async function loadPatternKeys(tx: Tx): Promise<PatternKeyStatus[]> {
  const rows = await tx<{ key: string; approved: boolean; draft: number | null; start: string | null; hours: number | null }[]>`
    with keys as (
      select key from config_versions where tenant_id = app.tenant_id() and kind = 'schedule.pattern'
      union select pattern_key from schedule_groups where tenant_id = app.tenant_id() and status = 'active'
      union select 'default')
    select k.key,
           exists (select 1 from config_versions c where c.tenant_id = app.tenant_id() and c.kind = 'schedule.pattern' and c.key = k.key and c.status = 'approved') as approved,
           (select max(version) from config_versions c where c.tenant_id = app.tenant_id() and c.kind = 'schedule.pattern' and c.key = k.key and c.status = 'draft') as draft,
           (select c.payload ->> 'shiftStart' from config_versions c where c.tenant_id = app.tenant_id() and c.kind = 'schedule.pattern' and c.key = k.key
              order by (c.status = 'approved') desc, c.version desc limit 1) as start,
           (select (c.payload ->> 'shiftHours')::float8 from config_versions c where c.tenant_id = app.tenant_id() and c.kind = 'schedule.pattern' and c.key = k.key
              order by (c.status = 'approved') desc, c.version desc limit 1) as hours
    from keys k order by (k.key = 'default') desc, k.key`;
  return rows.map((r) => ({ key: r.key, approved: r.approved, draftVersion: r.draft, shiftStart: r.start, shiftHours: r.hours }));
}

export type SetupUnit = { id: string; name: string; groupId: string | null; patternKey: string };
export type SetupSeat = { id: string; label: string; unitId: string; unit: string; splits: SeatSplit[]; shiftStart: string; shiftHours: number };

/** Units with their schedule group, and seats with their splits and their unit's shift start. */
export async function loadStructureLists(tx: Tx): Promise<{ units: SetupUnit[]; seats: SetupSeat[] }> {
  const keys = new Map((await loadPatternKeys(tx)).map((k) => [k.key, k]));
  const units = await tx<{ id: string; name: string; group_id: string | null; pattern_key: string | null }[]>`
    select ou.id, ou.name, ou.schedule_group_id as group_id, g.pattern_key
    from org_units ou left join schedule_groups g on g.id = ou.schedule_group_id and g.status = 'active'
    where ou.tenant_id = app.tenant_id() and ou.status = 'active' order by ou.path limit 500`;
  const seats = await tx<{ id: string; label: string; unit_id: string; unit: string; splits: unknown; pattern_key: string | null }[]>`
    select s.id, s.label, s.org_unit_id as unit_id, ou.name as unit, s.splits, g.pattern_key
    from seats s join org_units ou on ou.id = s.org_unit_id left join schedule_groups g on g.id = ou.schedule_group_id and g.status = 'active'
    where s.tenant_id = app.tenant_id() and s.status = 'active' order by ou.path, s.sort, s.label limit 500`;
  const startOf = (k: string | null) => keys.get(k ?? PATTERN_KEY)?.shiftStart ?? keys.get(PATTERN_KEY)?.shiftStart ?? '07:00';
  const hoursOf = (k: string | null) => keys.get(k ?? PATTERN_KEY)?.shiftHours ?? keys.get(PATTERN_KEY)?.shiftHours ?? 24;
  return {
    units: units.map((u) => ({ id: u.id, name: u.name, groupId: u.group_id, patternKey: u.pattern_key ?? PATTERN_KEY })),
    seats: seats.map((s) => ({
      id: s.id, label: s.label, unitId: s.unit_id, unit: s.unit, splits: parseSplits(s.splits),
      shiftStart: startOf(s.pattern_key), shiftHours: hoursOf(s.pattern_key),
    })),
  };
}
