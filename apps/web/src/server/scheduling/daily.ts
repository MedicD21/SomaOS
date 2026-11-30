import 'server-only';
import {
  addDays,
  localPlusHoursToInstant,
  localToInstant,
  operationalWindow,
  seatCoverage,
  type IsoDate,
  type SeatSplit,
  type ShiftPattern,
  type Span,
} from '@soma/schedule-engine';
import type { Tx } from '@/server/db';
import { loadSeats } from './load';
import { PATTERN_KEY } from './patterns';
import { dayStartAt, parseSplits } from './structure';

/**
 * The Daily Summary (research 06 §1.9): one block per unit, one row per seat piece over the
 * operational day (split seats show as several rows; an uncovered piece reads "Open"), then extra
 * hours, trades, time off and events. Week and month views reuse the same rows per day.
 * Everything runs as the signed-in user, so RLS decides what each section shows.
 */

export type DailyFilter = { groupId: string | null; unitId: string | null };

export type DailySeatRow = {
  key: string;
  seatId: string;
  position: string;
  required: boolean;
  kind: 'assigned' | 'open';
  start: Date;
  end: Date;
  memberId: string | null;
  memberName: string | null;
  type: string | null;
  acting: boolean;
  payCode: string | null;
  /** Time-clock punches, when the department records them (not yet: no time clock is stored). */
  clockIn: Date | null;
  clockOut: Date | null;
};

export type DailyUnit = {
  id: string;
  name: string;
  path: string;
  group: string | null;
  shiftStart: string;
  rows: DailySeatRow[];
  /** Required seat pieces nobody covers. */
  open: number;
  splits: { seatId: string; position: string; options: SeatSplit[] }[];
};

export type DailyDay = { date: IsoDate; window: Span; units: DailyUnit[] };

export type ExtraHoursRow = { id: string; memberName: string; type: string; start: Date | null; end: Date | null; hours: number; note: string | null; payCode: string | null };
export type TradeRow = { id: string; requester: string; counterparty: string; status: string; start: Date; end: Date };
export type TimeOffRow = { id: string; memberName: string; type: string; startDate: IsoDate; endDate: IsoDate; hours: number; status: string };
export type EventRow = { id: string; title: string; location: string | null; unit: string | null; start: Date; end: Date };

export type DailySummary = DailyDay & {
  tz: string;
  dayStart: string;
  extra: ExtraHoursRow[];
  trades: TradeRow[];
  timeOff: TimeOffRow[];
  events: EventRow[];
};

type UnitRow = { id: string; name: string; path: string; group_label: string | null; pattern_key: string | null; tz: string };
type AsgRow = { id: string; seat_id: string; member_id: string; name: string; type: string; acting: boolean; start: Date; end: Date; group_key: string };

async function tenantTz(tx: Tx): Promise<string> {
  const [row] = await tx<{ tz: string }[]>`select timezone as tz from tenants where id = app.tenant_id()`;
  return row!.tz;
}

/** Units (with active seats) in the filter, with their schedule group and pattern key. */
async function loadUnits(tx: Tx, filter: DailyFilter): Promise<UnitRow[]> {
  return [
    ...(await tx<UnitRow[]>`
      select ou.id, ou.name, ou.path::text as path, g.label as group_label, g.pattern_key,
             coalesce(ou.timezone, t.timezone) as tz
      from org_units ou
      join tenants t on t.id = ou.tenant_id
      left join schedule_groups g on g.id = ou.schedule_group_id and g.status = 'active'
      where ou.tenant_id = app.tenant_id() and ou.status = 'active'
        and exists (select 1 from seats s where s.org_unit_id = ou.id and s.status = 'active')
        ${filter.groupId ? tx`and ou.schedule_group_id = ${filter.groupId}` : tx``}
        ${filter.unitId ? tx`and ou.path operator(extensions.<@) (select p.path from org_units p where p.id = ${filter.unitId})` : tx``}
      order by g.sort nulls last, ou.path
      limit 300`),
  ];
}

/** Approved patterns by key, each as its versions (oldest first). */
async function loadPatternsByKey(tx: Tx): Promise<Map<string, { from: Date; to: Date | null; payload: ShiftPattern }[]>> {
  const rows = await tx<{ key: string; from: Date | null; to: Date | null; payload: ShiftPattern }[]>`
    select key, lower(effective) as "from", upper(effective) as "to", payload from config_versions
    where tenant_id = app.tenant_id() and kind = 'schedule.pattern' and status = 'approved'
    order by lower(effective) nulls first`;
  const out = new Map<string, { from: Date; to: Date | null; payload: ShiftPattern }[]>();
  for (const r of rows) out.set(r.key, [...(out.get(r.key) ?? []), { from: r.from ?? new Date(0), to: r.to, payload: r.payload }]);
  return out;
}

function patternFor(byKey: Map<string, { from: Date; to: Date | null; payload: ShiftPattern }[]>, key: string | null, at: Date): ShiftPattern | null {
  const pick = (k: string) => byKey.get(k)?.find((v) => v.from.getTime() <= at.getTime() && (v.to === null || at.getTime() < v.to.getTime()))?.payload ?? null;
  return (key ? pick(key) : null) ?? pick(PATTERN_KEY);
}

/** Pay code label per (employee group, work type), from the approved pay rules at `at`. */
async function loadPayCodes(tx: Tx, at: Date): Promise<(groupKey: string, type: string) => string | null> {
  const rules = await tx<{ key: string; payload: { assignments?: Record<string, { code?: string }> } }[]>`
    select key, payload from config_versions
    where tenant_id = app.tenant_id() and kind = 'pay.rules' and status = 'approved' and effective @> ${at.toISOString()}::timestamptz`;
  const labels = new Map((await tx<{ key: string; label: string }[]>`select key, label from pay_codes where tenant_id = app.tenant_id()`).map((c) => [c.key, c.label]));
  const byGroup = new Map(rules.map((r) => [r.key, r.payload.assignments ?? {}]));
  return (groupKey, type) => {
    const code = (byGroup.get(groupKey) ?? byGroup.get('default'))?.[type]?.code;
    return code ? (labels.get(code) ?? code) : null;
  };
}

/** Seat rows per unit for each operational day in [from, from + days). */
export async function loadScheduleDays(tx: Tx, from: IsoDate, days: number, filter: DailyFilter): Promise<{ tz: string; dayStart: string; days: DailyDay[] }> {
  const tz = await tenantTz(tx);
  const dayStart = await dayStartAt(tx, localToInstant(from, '12:00', tz));
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const windows = dates.map((d) => operationalWindow(d, dayStart, tz));
  const rangeStart = windows[0]!.start;
  const rangeEnd = windows.at(-1)!.end;

  const units = await loadUnits(tx, filter);
  if (units.length === 0) return { tz, dayStart, days: dates.map((date, i) => ({ date, window: windows[i]!, units: [] })) };
  const seats = await loadSeats(tx, { orgUnitIds: units.map((u) => u.id) });
  const splitRows = await tx<{ id: string; splits: unknown }[]>`select id, splits from seats where id = any (${seats.map((s) => s.id)}::uuid[])`;
  const splitsOf = new Map(splitRows.map((r) => [r.id, parseSplits(r.splits)]));
  const patterns = await loadPatternsByKey(tx);
  // Shifts start before the operational day when a unit starts earlier than the day start; pad a day.
  const asg = seats.length
    ? await tx<AsgRow[]>`
        select a.id, a.seat_id, a.member_id, m.first_name || ' ' || m.last_name as name, a.type, a.acting,
               lower(a.during) as start, upper(a.during) as "end", coalesce(eg.key, 'default') as group_key
        from shift_assignments a
        join members m on m.id = a.member_id
        left join employee_groups eg on eg.id = m.employee_group_id
        where a.tenant_id = app.tenant_id() and a.status = 'scheduled' and a.seat_id = any (${seats.map((s) => s.id)}::uuid[])
          and a.during && tstzrange(${new Date(rangeStart.getTime() - 86_400_000).toISOString()}::timestamptz, ${new Date(rangeEnd.getTime() + 86_400_000).toISOString()}::timestamptz)
        order by lower(a.during)
        limit 20000`
    : [];
  const bySeat = new Map<string, AsgRow[]>();
  for (const a of asg) bySeat.set(a.seat_id, [...(bySeat.get(a.seat_id) ?? []), a]);
  const payCode = await loadPayCodes(tx, rangeStart);

  const out: DailyDay[] = dates.map((date, i) => {
    const window = windows[i]!;
    return {
      date,
      window,
      units: units.map((u) => {
        const pattern = patternFor(patterns, u.pattern_key, window.start);
        const shiftStart = pattern?.shiftStart ?? dayStart;
        // The unit's shift for this date (its own start time, e.g. 07:30 for command units).
        const seatWindow: Span = pattern
          ? { start: localToInstant(date, pattern.shiftStart, u.tz), end: localPlusHoursToInstant(date, pattern.shiftStart, pattern.shiftHours, u.tz) }
          : window;
        const unitSeats = seats.filter((s) => s.orgUnitId === u.id);
        const rows: DailySeatRow[] = unitSeats.flatMap((s) =>
          seatCoverage(seatWindow, (bySeat.get(s.id) ?? []).map((a) => ({ ...a }))).map((r, n) => ({
            key: `${s.id}-${n}`,
            seatId: s.id,
            position: s.label,
            required: s.required,
            kind: r.kind,
            start: r.start,
            end: r.end,
            memberId: r.kind === 'assigned' ? r.assignment.member_id : null,
            memberName: r.kind === 'assigned' ? r.assignment.name : null,
            type: r.kind === 'assigned' ? r.assignment.type : null,
            acting: r.kind === 'assigned' ? r.assignment.acting : false,
            payCode: r.kind === 'assigned' ? payCode(r.assignment.group_key, r.assignment.type) : null,
            clockIn: null,
            clockOut: null,
          })),
        );
        return {
          id: u.id,
          name: u.name,
          path: u.path,
          group: u.group_label,
          shiftStart,
          rows,
          open: rows.filter((r) => r.kind === 'open' && r.required).length,
          splits: unitSeats.filter((s) => (splitsOf.get(s.id) ?? []).length > 0).map((s) => ({ seatId: s.id, position: s.label, options: splitsOf.get(s.id)! })),
        };
      }),
    };
  });
  return { tz, dayStart, days: out };
}

/** The Daily Summary for one operational day, with its extra hours, trades, time off and events. */
export async function loadDailySummary(tx: Tx, date: IsoDate, filter: DailyFilter): Promise<DailySummary> {
  const { tz, dayStart, days } = await loadScheduleDays(tx, date, 1, filter);
  const day = days[0]!;
  const lo = day.window.start.toISOString();
  const hi = day.window.end.toISOString();
  const payCode = await loadPayCodes(tx, day.window.start);

  const seatless = await tx<{ id: string; name: string; type: string; start: Date; end: Date; group_key: string }[]>`
    select a.id, m.first_name || ' ' || m.last_name as name, a.type, lower(a.during) as start, upper(a.during) as "end",
           coalesce(eg.key, 'default') as group_key
    from shift_assignments a join members m on m.id = a.member_id left join employee_groups eg on eg.id = m.employee_group_id
    where a.tenant_id = app.tenant_id() and a.status = 'scheduled' and a.seat_id is null and a.type <> 'kelly'
      and a.during && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
    order by lower(a.during) limit 200`;
  const entries = await tx<{ id: string; name: string; type: string; hours: number; reason: string; group_key: string }[]>`
    select e.id, m.first_name || ' ' || m.last_name as name, e.type, e.hours::float8 as hours, e.reason, coalesce(eg.key, 'default') as group_key
    from time_entries e join members m on m.id = e.member_id left join employee_groups eg on eg.id = m.employee_group_id
    where e.tenant_id = app.tenant_id() and e.status = 'active' and e.work_date = ${date}::date
    order by m.last_name limit 200`;
  const extra: ExtraHoursRow[] = [
    ...seatless.map((a) => ({
      id: a.id, memberName: a.name, type: a.type, start: a.start, end: a.end,
      hours: Math.round(((a.end.getTime() - a.start.getTime()) / 3.6e6) * 100) / 100, note: null, payCode: payCode(a.group_key, a.type),
    })),
    ...entries.map((e) => ({ id: e.id, memberName: e.name, type: e.type, start: null, end: null, hours: e.hours, note: e.reason, payCode: payCode(e.group_key, e.type) })),
  ];

  const trades = await tx<{ id: string; requester: string; counterparty: string; status: string; start: Date; end: Date }[]>`
    select t.id, rm.first_name || ' ' || rm.last_name as requester, cm.first_name || ' ' || cm.last_name as counterparty, t.status,
           lower(ra.during) as start, upper(ra.during) as "end"
    from shift_trades t
    join members rm on rm.id = t.requester_id
    join members cm on cm.id = t.counterparty_id
    join shift_assignments ra on ra.id = t.requester_assignment_id
    join shift_assignments ca on ca.id = t.counterparty_assignment_id
    where t.tenant_id = app.tenant_id() and t.status in ('awaiting_member', 'awaiting_approval', 'approved')
      and (ra.during && tstzrange(${lo}::timestamptz, ${hi}::timestamptz) or ca.during && tstzrange(${lo}::timestamptz, ${hi}::timestamptz))
    order by lower(ra.during) limit 100`;

  const timeOff = await tx<{ id: string; name: string; type: string; start_date: string; end_date: string; hours: number; status: string }[]>`
    select r.id, m.first_name || ' ' || m.last_name as name, lt.label as type, r.start_date::text, r.end_date::text, r.hours::float8 as hours, r.status
    from leave_requests r join members m on m.id = r.member_id join leave_types lt on lt.id = r.leave_type_id
    where r.tenant_id = app.tenant_id() and r.status in ('approved', 'pending') and ${date}::date between r.start_date and r.end_date
    order by m.last_name limit 200`;

  const events = await tx<{ id: string; title: string; location: string | null; unit: string | null; start: Date; end: Date }[]>`
    select s.id, s.title, s.location_text as location, ou.name as unit, s.starts_at as start, s.ends_at as "end"
    from training_sessions s left join org_units ou on ou.id = s.org_unit_id
    where s.tenant_id = app.tenant_id() and s.status in ('scheduled', 'completed')
      and tstzrange(s.starts_at, s.ends_at) && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
    order by s.starts_at limit 100`;

  return {
    ...day,
    tz,
    dayStart,
    extra,
    trades: [...trades],
    timeOff: timeOff.map((r) => ({ id: r.id, memberName: r.name, type: r.type, startDate: r.start_date, endDate: r.end_date, hours: r.hours, status: r.status })),
    events: [...events],
  };
}

/** Saved daily/month views of the signed-in user. */
export async function loadViewPrefs(tx: Tx, view: 'daily' | 'month'): Promise<{ id: string; name: string; settings: Record<string, string> }[]> {
  return [
    ...(await tx<{ id: string; name: string; settings: Record<string, string> }[]>`
      select id, name, settings from schedule_view_prefs
      where tenant_id = app.tenant_id() and user_id = auth.uid() and view = ${view} and status = 'active'
      order by lower(name) limit 50`),
  ];
}
