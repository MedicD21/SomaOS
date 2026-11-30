import Link from 'next/link';
import { addDays, localDateOf, platoonsOn, type IsoDate, type ShiftPattern } from '@soma/schedule-engine';
import { dailyQuerySchema, type DailyViewMode } from '@soma/validators';
import { Forbidden } from '@/components/forbidden';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/field';
import { check, getRequestContext, hasAny, t, withCtxDb } from '@/server/context';
import {
  loadDailySummary,
  loadScheduleDays,
  loadViewPrefs,
  type DailyDay,
  type DailySeatRow,
  type DailySummary,
  type DailyUnit,
} from '@/server/scheduling/daily';
import { PATTERN_KEY } from '@/server/scheduling/patterns';
import { loadScheduleGroups, patternAt } from '@/server/scheduling/structure';
import { RemoveViewForm, SaveViewForm } from './forms';

/**
 * Daily Summary (research 06 §1.9): one block per unit with a row per seat piece over the operational
 * day, then extra hours, trades, time off and events. Day / week / month, a filter and saved views.
 */

const TYPE_LABEL: Record<string, string> = {
  regular: 'Regular', overtime: 'Overtime', trade: 'Trade', holdover: 'Holdover', callback: 'Callback',
  acting: 'Acting', training: 'Training', detail: 'Detail', kelly: 'Kelly day',
};
const TRADE_STATUS: Record<string, string> = { awaiting_member: 'Waiting for the member', awaiting_approval: 'Waiting for approval', approved: 'Approved' };
const SECTIONS = [
  { key: 'extra', label: 'Extra hours' },
  { key: 'trades', label: 'Trades' },
  { key: 'leave', label: 'Time off' },
  { key: 'events', label: 'Events' },
] as const;

const navLink = 'inline-flex min-h-11 items-center rounded-md border border-line bg-surface px-4 text-sm font-semibold';

function clock(d: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}
function longDate(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
function shortDate(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
const isDate = (d: string | undefined): d is string => !!d && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** Sunday of the week containing `d`. */
const weekStart = (d: IsoDate): IsoDate => addDays(d, -new Date(`${d}T12:00:00Z`).getUTCDay());

export default async function DailyPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return <Forbidden reason="Scheduling is not enabled for this department." />;
  if (!hasAny(ctx, 'scheduling.roster.view')) return <Forbidden reason="no active grant for scheduling.roster.view" />;

  const q = dailyQuerySchema.parse(sp);
  const tz = ctx.tenant.timezone;
  const today = localDateOf(new Date(), tz);
  const date = isDate(q.date) ? q.date : today;
  const filter = { groupId: q.group, unitId: q.unit };
  const hidden = new Set<string>(q.hide);
  const platoonWord = t(ctx, 'shift', 'Shift');

  const data = await withCtxDb(ctx, async (tx) => {
    const groups = await loadScheduleGroups(tx);
    const units = [...(await tx<{ id: string; name: string }[]>`
      select ou.id, ou.name from org_units ou
      where ou.status = 'active' and exists (select 1 from seats s where s.org_unit_id = ou.id and s.status = 'active')
      order by ou.path limit 300`)];
    const prefs = await loadViewPrefs(tx, 'daily');
    const shifts = new Map((await tx<{ key: string; label: string }[]>`select key, label from shifts`).map((s) => [s.key, s.label]));
    if (q.view === 'day') return { groups, units, prefs, shifts, day: await loadDailySummary(tx, date, filter), range: null, pattern: null };
    const from = q.view === 'week' ? weekStart(date) : `${date.slice(0, 7)}-01`;
    const days = q.view === 'week' ? 7 : new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
    const range = await loadScheduleDays(tx, from, days, filter);
    const pattern = await patternAt(tx, PATTERN_KEY, new Date(`${from}T12:00:00Z`));
    return { groups, units, prefs, shifts, day: null, range, pattern };
  });

  // Units outside the caller's view scope are left out.
  const visible = (u: DailyUnit) => check(ctx, 'scheduling.roster.view', { orgUnitPath: u.path }).allowed;
  const params = (over: Record<string, string | null>) => {
    const base: Record<string, string | null> = { view: q.view, date, group: q.group, unit: q.unit, hide: q.hide.join(',') || null, ...over };
    const s = new URLSearchParams(Object.entries(base).filter((e): e is [string, string] => !!e[1]));
    return `/daily?${s.toString()}`;
  };
  const step = (n: number) => (q.view === 'day' ? addDays(date, n) : q.view === 'week' ? addDays(date, 7 * n) : shiftMonth(date, n));
  const savedSettings: Record<string, string> = Object.fromEntries(
    Object.entries({ view: q.view, group: q.group ?? '', unit: q.unit ?? '', hide: q.hide.join(',') }).filter(([, v]) => v),
  );
  const title = q.view === 'day' ? longDate(date) : q.view === 'week' ? `Week of ${shortDate(weekStart(date))}` : monthTitle(date);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h1 className="text-2xl font-bold">Daily summary — {title}</h1>
        <nav aria-label="View" className="flex flex-wrap gap-2">
          {(['day', 'week', 'month'] as DailyViewMode[]).map((v) => (
            <Link key={v} href={params({ view: v })} aria-current={q.view === v ? 'page' : undefined}
              className={`${navLink} ${q.view === v ? 'border-fg' : ''}`}>
              {v === 'day' ? 'Day' : v === 'week' ? 'Week' : 'Month'}
            </Link>
          ))}
        </nav>
        <div className="flex flex-wrap items-end gap-3">
          <Link href={params({ date: step(-1) })} className={navLink}>Previous</Link>
          <Link href={params({ date: step(1) })} className={navLink}>Next</Link>
          {date !== today && <Link href={params({ date: today })} className="inline-flex min-h-11 items-center px-2 text-sm underline">Today</Link>}
          <form method="get" action="/daily" aria-label="Filter the schedule" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="view" value={q.view} />
            {q.hide.length > 0 && <input type="hidden" name="hide" value={q.hide.join(',')} />}
            <Field id="daily-date" label="Date"><Input id="daily-date" name="date" type="date" defaultValue={date} required /></Field>
            {data.groups.length > 0 && (
              <Field id="daily-group" label="Schedule">
                <Select id="daily-group" name="group" defaultValue={q.group ?? ''}>
                  <option value="">All schedules</option>
                  {data.groups.filter((g) => g.status === 'active').map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
              </Field>
            )}
            <Field id="daily-unit" label="Unit">
              <Select id="daily-unit" name="unit" defaultValue={q.unit ?? ''}>
                <option value="">All units</option>
                {data.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </Field>
            <Button type="submit" variant="secondary">Show</Button>
          </form>
        </div>
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold">Saved views ({data.prefs.length})</summary>
          <div className="mt-2 space-y-3">
            {data.prefs.length > 0 && (
              <ul className="space-y-2">
                {data.prefs.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3">
                    <Link className="underline" href={`/daily?${new URLSearchParams({ ...p.settings, date }).toString()}`}>{p.name}</Link>
                    <RemoveViewForm id={p.id} name={p.name} path="/daily" />
                  </li>
                ))}
              </ul>
            )}
            <SaveViewForm view="daily" settings={savedSettings} />
          </div>
        </details>
      </div>

      {data.day && (
        <DayView day={data.day} visible={visible} hidden={hidden} toggle={(k) => params({ hide: toggleHide(q.hide, k) })} />
      )}
      {data.range && q.view === 'week' && <WeekView days={data.range.days} tz={data.range.tz} visible={visible} dayHref={(d) => params({ view: 'day', date: d })} />}
      {data.range && q.view === 'month' && (
        <MonthView days={data.range.days} pattern={data.pattern} tz={data.range.tz} shifts={data.shifts} platoonWord={platoonWord}
          visible={visible} dayHref={(d) => params({ view: 'day', date: d })} />
      )}
    </div>
  );
}

function toggleHide(hide: string[], key: string): string | null {
  const next = hide.includes(key) ? hide.filter((h) => h !== key) : [...hide, key];
  return next.join(',') || null;
}

function shiftMonth(d: IsoDate, n: number): IsoDate {
  const [y, m] = d.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
function monthTitle(d: IsoDate): string {
  return new Date(`${d.slice(0, 7)}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// Day ------------------------------------------------------------------------------------------

function DayView({ day, visible, hidden, toggle }: { day: DailySummary; visible: (u: DailyUnit) => boolean; hidden: Set<string>; toggle: (k: string) => string }) {
  const units = day.units.filter(visible);
  const open = units.reduce((n, u) => n + u.open, 0);
  return (
    <>
      <p className="text-sm text-muted">
        Operational day {clock(day.window.start, day.tz)} to {clock(day.window.end, day.tz)} (day starts at {day.dayStart}).{' '}
        <span data-testid="open-pieces">{open}</span> open {open === 1 ? 'piece' : 'pieces'}.
      </p>
      {units.length === 0 && <Card><p>No units with seats match this filter.</p></Card>}
      {units.map((u) => <UnitBlock key={u.id} unit={u} tz={day.tz} />)}

      <nav aria-label="Sections" className="flex flex-wrap gap-2">
        {SECTIONS.map((s) => (
          <Link key={s.key} href={toggle(s.key)} className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm"
            aria-pressed={!hidden.has(s.key)}>
            {hidden.has(s.key) ? `Show ${s.label.toLowerCase()}` : `Hide ${s.label.toLowerCase()}`}
          </Link>
        ))}
      </nav>
      {!hidden.has('extra') && (
        <Section title="Extra hours" empty="No extra hours." rows={day.extra} head={['Member', 'Type', 'Start', 'Stop', 'Hours', 'Pay code']}
          cells={(r) => [r.memberName, TYPE_LABEL[r.type] ?? r.type, r.start ? clock(r.start, day.tz) : '—', r.end ? clock(r.end, day.tz) : '—', String(r.hours), r.payCode ?? '—']} />
      )}
      {!hidden.has('trades') && (
        <Section title="Trades" empty="No trades." rows={day.trades} head={['Requested by', 'With', 'Start', 'Stop', 'Status']}
          cells={(r) => [r.requester, r.counterparty, clock(r.start, day.tz), clock(r.end, day.tz), TRADE_STATUS[r.status] ?? r.status]} />
      )}
      {!hidden.has('leave') && (
        <Section title="Time off" empty="No time off." rows={day.timeOff} head={['Type', 'Start', 'Stop', 'Member', 'Hours', 'Status']}
          cells={(r) => [r.type, shortDate(r.startDate), shortDate(r.endDate), r.memberName, String(r.hours), r.status === 'pending' ? 'Pending' : 'Approved']} />
      )}
      {!hidden.has('events') && (
        <Section title="Events" empty="No events." rows={day.events} head={['Event', 'Where', 'Start', 'Stop']}
          cells={(r) => [r.title, [r.unit, r.location].filter(Boolean).join(' · ') || '—', clock(r.start, day.tz), clock(r.end, day.tz)]} />
      )}
    </>
  );
}

function UnitBlock({ unit, tz }: { unit: DailyUnit; tz: string }) {
  const headingId = `daily-unit-${unit.id}`;
  const hasClock = unit.rows.some((r) => r.clockIn || r.clockOut);
  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-line bg-surface p-4 shadow-sm sm:p-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold">{unit.name}</h2>
        <p className="text-sm text-muted">
          {unit.group ? `${unit.group} · ` : ''}starts {unit.shiftStart}
          {unit.open > 0 && <span className="ml-2 font-semibold text-danger">{unit.open} open</span>}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="sr-only">{unit.name} seats</caption>
          <thead>
            <tr>
              <th scope="col" className="py-2 pr-3">Start</th>
              <th scope="col" className="pr-3">Stop</th>
              <th scope="col" className="pr-3">Position</th>
              <th scope="col" className="pr-3">Member</th>
              {hasClock && <th scope="col" className="pr-3">Clock in</th>}
              {hasClock && <th scope="col" className="pr-3">Clock out</th>}
              <th scope="col">Pay code</th>
            </tr>
          </thead>
          <tbody>
            {unit.rows.map((r) => <SeatRow key={r.key} row={r} tz={tz} hasClock={hasClock} />)}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SeatRow({ row: r, tz, hasClock }: { row: DailySeatRow; tz: string; hasClock: boolean }) {
  return (
    <tr className="border-t border-line align-top" data-kind={r.kind}>
      <td className="py-2 pr-3 whitespace-nowrap">{clock(r.start, tz)}</td>
      <td className="py-2 pr-3 whitespace-nowrap">{clock(r.end, tz)}</td>
      <th scope="row" className="py-2 pr-3 font-medium">{r.position}</th>
      <td className="py-2 pr-3">
        {r.kind === 'open' ? (
          <span className={r.required ? 'font-semibold text-danger' : 'text-muted'}>Open</span>
        ) : (
          <>
            {r.memberName}
            {r.type && r.type !== 'regular' && <span className="ml-2 rounded border border-line px-1.5 py-0.5 text-xs font-semibold">{TYPE_LABEL[r.type] ?? r.type}</span>}
            {r.acting && r.type !== 'acting' && <span className="ml-2 rounded border border-line px-1.5 py-0.5 text-xs font-semibold">Acting</span>}
          </>
        )}
      </td>
      {hasClock && <td className="py-2 pr-3">{r.clockIn ? clock(r.clockIn, tz) : '—'}</td>}
      {hasClock && <td className="py-2 pr-3">{r.clockOut ? clock(r.clockOut, tz) : '—'}</td>}
      <td className="py-2">{r.payCode ?? (r.kind === 'open' ? '' : '—')}</td>
    </tr>
  );
}

function Section<R extends { id: string }>({ title, empty, rows, head, cells }: { title: string; empty: string; rows: R[]; head: string[]; cells: (r: R) => string[] }) {
  const id = `daily-section-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="rounded-lg border border-line bg-surface p-4 shadow-sm sm:p-6">
      <h2 id={id} className="mb-3 text-lg font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted">{empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr>{head.map((h) => <th key={h} scope="col" className="py-2 pr-3">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line">{cells(r).map((c, i) => <td key={i} className="py-2 pr-3">{c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// Week -----------------------------------------------------------------------------------------

function WeekView({ days, tz, visible, dayHref }: { days: DailyDay[]; tz: string; visible: (u: DailyUnit) => boolean; dayHref: (d: string) => string }) {
  const units = (days[0]?.units ?? []).filter(visible);
  if (units.length === 0) return <Card><p>No units with seats match this filter.</p></Card>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
        <caption className="pb-2 text-left font-semibold">Week by unit</caption>
        <thead>
          <tr>
            <th scope="col" className="w-32 border border-line p-2 text-left">Unit</th>
            {days.map((d) => (
              <th key={d.date} scope="col" className="border border-line p-2 text-left">
                <Link className="underline" href={dayHref(d.date)}>{shortDate(d.date)}</Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {units.map((u) => (
            <tr key={u.id}>
              <th scope="row" className="border border-line p-2 text-left align-top font-semibold">{u.name}</th>
              {days.map((d) => {
                const du = d.units.find((x) => x.id === u.id);
                return (
                  <td key={d.date} className="border border-line p-2 align-top">
                    <ul className="space-y-1">
                      {(du?.rows ?? []).map((r) => (
                        <li key={r.key} className={r.kind === 'open' && r.required ? 'font-semibold text-danger' : ''}>
                          <span className="text-muted">{r.position}: </span>
                          {r.kind === 'open' ? 'Open' : r.memberName}
                          {rowIsPartial(r, du) && <span className="text-muted"> {clock(r.start, tz)}–{clock(r.end, tz)}</span>}
                        </li>
                      ))}
                    </ul>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A row that covers only part of its seat's day (a split piece) shows its times. */
function rowIsPartial(r: DailySeatRow, unit: DailyUnit | undefined): boolean {
  return (unit?.rows.filter((x) => x.seatId === r.seatId).length ?? 1) > 1;
}

// Month ----------------------------------------------------------------------------------------

function MonthView({ days, pattern, tz, shifts, platoonWord, visible, dayHref }: {
  days: DailyDay[];
  pattern: ShiftPattern | null;
  tz: string;
  shifts: Map<string, string>;
  platoonWord: string;
  visible: (u: DailyUnit) => boolean;
  dayHref: (d: string) => string;
}) {
  const first = days[0]!.date;
  const lead = new Date(`${first}T12:00:00Z`).getUTCDay();
  const cells: (DailyDay | null)[] = [...Array<null>(lead).fill(null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[48rem] table-fixed border-collapse text-sm">
        <caption className="pb-2 text-left font-semibold">Open pieces by day</caption>
        <thead>
          <tr>{['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((w) => <th key={w} scope="col" className="border border-line p-2 text-left">{w}</th>)}</tr>
        </thead>
        <tbody>
          {weeks.map((w, i) => (
            <tr key={i}>
              {w.map((d, j) => {
                if (!d) return <td key={j} className="h-24 border border-line p-2" />;
                const open = d.units.filter(visible).reduce((n, u) => n + u.open, 0);
                const platoons = pattern ? platoonsOn(pattern, d.date, tz).map((k) => shifts.get(k) ?? k) : [];
                return (
                  <td key={j} className="h-24 border border-line p-2 align-top" data-date={d.date}>
                    <Link className="block font-semibold underline" href={dayHref(d.date)}>{Number(d.date.slice(8))}</Link>
                    {platoons.length > 0 && <span className="block text-xs text-muted" title={platoonWord}>{platoons.join(', ')}</span>}
                    <span className={`block ${open > 0 ? 'font-semibold text-danger' : 'text-muted'}`}>{open > 0 ? `${open} open` : 'Covered'}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
