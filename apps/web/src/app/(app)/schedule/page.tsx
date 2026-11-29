import Link from 'next/link';
import { addDays, localDateOf, platoonsOn, startOfLocalDay, type ShiftPattern } from '@soma/schedule-engine';
import { MONTH_LAYERS } from '@soma/validators';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, t, withCtxDb } from '@/server/context';
import { loadViewPrefs } from '@/server/scheduling/daily';
import { PATTERN_KEY } from '@/server/scheduling/patterns';
import { patternAt } from '@/server/scheduling/structure';
import { RemoveViewForm, SaveViewForm } from '../daily/forms';

/**
 * My schedule, month view (research 06 §1.9): a calendar with the platoon on duty printed on every
 * day, chips for my shifts, time off, trades, open shifts and events, and toggles for what shows.
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

type Layer = (typeof MONTH_LAYERS)[number];
const LAYER_LABEL: Record<Layer, string> = { shifts: 'Scheduled time', leave: 'Time off', trades: 'Trades', open: 'Open shifts', events: 'Events' };

type Shift = { id: string; date: string; start: Date; end: Date; type: string; kelly: boolean; place: string; tz: string };
type Chip = { id: string; date: string; layer: Exclude<Layer, 'shifts'>; title: string; detail: string };

const TYPE_LABEL: Record<string, string> = {
  regular: 'Regular', overtime: 'Overtime', trade: 'Trade', holdover: 'Holdover', callback: 'Callback',
  acting: 'Acting', training: 'Training', detail: 'Detail', kelly: 'Kelly day',
};

function monthBounds(key: string): { first: string; next: string; prev: string; after: string } {
  const [y, m] = key.split('-').map(Number) as [number, number];
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return {
    first: iso(new Date(Date.UTC(y, m - 1, 1))),
    next: iso(new Date(Date.UTC(y, m, 1))),
    prev: iso(new Date(Date.UTC(y, m - 2, 1))).slice(0, 7),
    after: iso(new Date(Date.UTC(y, m, 1))).slice(0, 7),
  };
}

function clock(d: Date, tz: string, withZone = false): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(withZone ? { timeZoneName: 'short' } : {}),
  }).format(d);
}

function hours(s: { start: Date; end: Date }): string {
  return `${Math.round(((s.end.getTime() - s.start.getTime()) / 3_600_000) * 100) / 100} h`;
}

function ShiftBody({ s, tenantTz }: { s: Shift; tenantTz: string }) {
  const differs = s.tz !== tenantTz;
  return (
    <>
      <span className="block font-semibold">{s.kelly ? 'Kelly day' : s.place}</span>
      <span className="block">{clock(s.start, s.tz)}–{clock(s.end, s.tz, differs)} · {hours(s)}</span>
      {!s.kelly && <span className="block text-muted">{TYPE_LABEL[s.type] ?? s.type}</span>}
    </>
  );
}

const CHIP_STYLE: Record<Chip['layer'], string> = {
  leave: 'border-dashed',
  trades: 'border-dotted',
  open: 'border-dashed text-muted',
  events: '',
};

function ChipBody({ c }: { c: Chip }) {
  return (
    <div data-chip={c.layer} data-date={c.date} className={`mt-1 rounded border border-line p-1 ${CHIP_STYLE[c.layer]}`}>
      <span className="block font-semibold">{c.title}</span>
      <span className="block text-muted">{c.detail}</span>
    </div>
  );
}

export default async function SchedulePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return <Forbidden reason="Scheduling is not enabled for this department." />;

  const tenantTz = ctx.tenant.timezone;
  const key = sp.month && MONTH.test(sp.month) ? sp.month : localDateOf(new Date(), tenantTz).slice(0, 7);
  const { first, next, prev, after } = monthBounds(key);
  const title = new Date(`${first}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  // Layers to show; all by default. `show` is a comma list.
  const show = new Set<Layer>(
    sp.show === undefined ? MONTH_LAYERS : sp.show.split(',').filter((s): s is Layer => (MONTH_LAYERS as readonly string[]).includes(s)),
  );
  const canClaim = hasAny(ctx, 'scheduling.openshift.claim');
  const platoonWord = t(ctx, 'shift', 'Shift');

  // Window padded by a day each side; the exact month is decided by each item's local start date below.
  const from = startOfLocalDay(addDays(first, -1), tenantTz);
  const to = startOfLocalDay(addDays(next, 1), tenantTz);
  const inMonth = (d: string) => d.startsWith(key);

  const data = await withCtxDb(ctx, async (tx) => {
    const pattern: ShiftPattern | null = await patternAt(tx, PATTERN_KEY, startOfLocalDay(first, tenantTz));
    const shiftLabels = new Map((await tx<{ key: string; label: string }[]>`select key, label from shifts`).map((s) => [s.key, s.label]));
    const prefs = await loadViewPrefs(tx, 'month');
    if (!ctx.memberId) return { pattern, shiftLabels, prefs, shifts: [], chips: [] as Chip[] };
    const lo = from.toISOString();
    const hi = to.toISOString();
    const rows = await tx<{ id: string; starts: Date; ends: Date; type: string; seat: string | null; unit: string | null; tz: string }[]>`
      select a.id, lower(a.during) as starts, upper(a.during) as ends, a.type,
             s.label as seat, ou.name as unit, coalesce(ou.timezone, t.timezone) as tz
      from shift_assignments a
      join tenants t on t.id = a.tenant_id
      left join seats s on s.id = a.seat_id
      left join org_units ou on ou.id = s.org_unit_id
      where a.member_id = app.my_member_id() and a.status = 'scheduled'
        and a.during && tstzrange(${lo}, ${hi})
      order by lower(a.during)`;
    const shifts: Shift[] = rows
      .map((r) => ({
        id: r.id, date: localDateOf(r.starts, r.tz), start: r.starts, end: r.ends, type: r.type, kelly: r.type === 'kelly',
        place: [r.unit, r.seat].filter(Boolean).join(' · ') || (TYPE_LABEL[r.type] ?? r.type), tz: r.tz,
      }))
      .filter((s) => inMonth(s.date));

    const chips: Chip[] = [];
    const leave = await tx<{ id: string; label: string; start_date: string; end_date: string; hours: number; status: string }[]>`
      select r.id, lt.label, r.start_date::text, r.end_date::text, r.hours::float8 as hours, r.status
      from leave_requests r join leave_types lt on lt.id = r.leave_type_id
      where r.member_id = app.my_member_id() and r.status in ('approved', 'pending')
        and r.start_date < ${next}::date and r.end_date >= ${first}::date
      limit 100`;
    for (const r of leave) {
      for (let d = r.start_date; d <= r.end_date; d = addDays(d, 1)) {
        if (inMonth(d)) chips.push({ id: `${r.id}-${d}`, date: d, layer: 'leave', title: r.label, detail: r.status === 'pending' ? 'Requested' : `${r.hours} h approved` });
      }
    }
    const trades = await tx<{ id: string; status: string; other: string; start: Date; tz: string }[]>`
      select t.id, t.status,
             case when t.requester_id = app.my_member_id() then cm.first_name || ' ' || cm.last_name else rm.first_name || ' ' || rm.last_name end as other,
             lower(a.during) as start, tz.timezone as tz
      from shift_trades t
      join members rm on rm.id = t.requester_id
      join members cm on cm.id = t.counterparty_id
      join shift_assignments a on a.id = case when t.requester_id = app.my_member_id() then t.requester_assignment_id else t.counterparty_assignment_id end
      join tenants tz on tz.id = t.tenant_id
      where (t.requester_id = app.my_member_id() or t.counterparty_id = app.my_member_id())
        and t.status in ('awaiting_member', 'awaiting_approval', 'approved')
        and a.during && tstzrange(${lo}, ${hi})
      limit 50`;
    for (const r of trades) {
      const d = localDateOf(r.start, r.tz);
      if (inMonth(d)) chips.push({ id: r.id, date: d, layer: 'trades', title: `Trade with ${r.other}`, detail: r.status === 'approved' ? 'Approved' : 'Pending' });
    }
    if (canClaim) {
      const open = await tx<{ id: string; seat: string; unit: string; start: Date; end: Date; tz: string }[]>`
        select o.id, s.label as seat, ou.name as unit, lower(o.during) as start, upper(o.during) as "end", coalesce(ou.timezone, t.timezone) as tz
        from open_shifts o join seats s on s.id = o.seat_id join org_units ou on ou.id = s.org_unit_id join tenants t on t.id = o.tenant_id
        where o.status = 'open' and upper(o.during) > now() and o.during && tstzrange(${lo}, ${hi})
        order by lower(o.during) limit 100`;
      for (const o of open) {
        const d = localDateOf(o.start, o.tz);
        if (inMonth(d)) chips.push({ id: o.id, date: d, layer: 'open', title: `Open: ${o.unit} ${o.seat}`, detail: `${clock(o.start, o.tz)}–${clock(o.end, o.tz)}` });
      }
    }
    const events = await tx<{ id: string; title: string; location: string | null; start: Date; end: Date }[]>`
      select s.id, s.title, coalesce(s.location_text, ou.name) as location, s.starts_at as start, s.ends_at as "end"
      from training_sessions s
      join training_enrollments e on e.session_id = s.id and e.member_id = app.my_member_id() and e.status = 'enrolled'
      left join org_units ou on ou.id = s.org_unit_id
      where s.status in ('scheduled', 'completed') and tstzrange(s.starts_at, s.ends_at) && tstzrange(${lo}, ${hi})
      order by s.starts_at limit 50`;
    for (const e of events) {
      const d = localDateOf(e.start, tenantTz);
      if (inMonth(d)) chips.push({ id: e.id, date: d, layer: 'events', title: e.title, detail: [`${clock(e.start, tenantTz)}–${clock(e.end, tenantTz)}`, e.location].filter(Boolean).join(' · ') });
    }
    return { pattern, shiftLabels, prefs, shifts, chips };
  });

  const shifts = show.has('shifts') ? data.shifts : [];
  const chips = data.chips.filter((c) => show.has(c.layer));
  const byDate = new Map<string, Shift[]>();
  for (const s of shifts) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
  const chipsByDate = new Map<string, Chip[]>();
  for (const c of chips) chipsByDate.set(c.date, [...(chipsByDate.get(c.date) ?? []), c]);
  const platoonOf = (d: string) => (data.pattern ? platoonsOn(data.pattern, d, tenantTz).map((k) => data.shiftLabels.get(k) ?? k).join(', ') : '');

  // Month grid: weeks start on Sunday.
  const firstDow = new Date(`${first}T00:00:00Z`).getUTCDay();
  const dayCount = Math.round((Date.parse(`${next}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000);
  const cells: (string | null)[] = [...Array<null>(firstDow).fill(null), ...Array.from({ length: dayCount }, (_, i) => addDays(first, i))];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const navLink = 'inline-flex min-h-11 items-center rounded-md border border-line bg-surface px-4 text-sm font-semibold';
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const layersFor = (canClaim ? MONTH_LAYERS : MONTH_LAYERS.filter((l) => l !== 'open'));
  const href = (month: string, layers: Set<Layer>) => {
    const all = layersFor.every((l) => layers.has(l));
    return `/schedule?month=${month}${all ? '' : `&show=${[...layers].join(',')}`}`;
  };
  const toggled = (l: Layer) => {
    const n = new Set(show);
    if (n.has(l)) n.delete(l);
    else n.add(l);
    return n;
  };
  const showParam = layersFor.every((l) => show.has(l)) ? '' : [...show].join(',');
  const hasAnything = data.shifts.length > 0 || data.chips.length > 0;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h1 className="text-2xl font-bold">My schedule — {title}</h1>
        <div className="flex flex-wrap gap-3">
          <Link href={href(prev, show)} className={navLink}>Previous month</Link>
          <Link href={href(after, show)} className={navLink}>Next month</Link>
          <Link href="/schedule" className="inline-flex min-h-11 items-center px-2 text-sm underline">This month</Link>
          {ctx.memberId && hasAny(ctx, 'leave.request') && ctx.tenant.enabledModules.includes('leave') && (
            <Link href="/leave" className="inline-flex min-h-11 items-center px-2 text-sm underline">Request time off</Link>
          )}
          {ctx.memberId && hasAny(ctx, 'scheduling.trade.request') && (
            <Link href="/trades" className="inline-flex min-h-11 items-center px-2 text-sm underline">Add trade request</Link>
          )}
        </div>
        <nav aria-label="What to show" className="flex flex-wrap gap-2">
          {layersFor.map((l) => (
            <Link key={l} href={href(key, toggled(l))}
              className={`inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm ${show.has(l) ? 'border-fg font-semibold' : 'border-line text-muted'}`}>
              <span aria-hidden="true">{show.has(l) ? '☑' : '☐'}</span> {LAYER_LABEL[l]}
              <span className="sr-only">{show.has(l) ? '(shown, select to hide)' : '(hidden, select to show)'}</span>
            </Link>
          ))}
        </nav>
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold">Saved views ({data.prefs.length})</summary>
          <div className="mt-2 space-y-3">
            {data.prefs.length > 0 && (
              <ul className="space-y-2">
                {data.prefs.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3">
                    <Link className="underline" href={`/schedule?${new URLSearchParams({ month: key, ...(p.settings.show ? { show: p.settings.show } : {}) }).toString()}`}>{p.name}</Link>
                    <RemoveViewForm id={p.id} name={p.name} path="/schedule" />
                  </li>
                ))}
              </ul>
            )}
            <SaveViewForm view="month" settings={showParam ? { show: showParam } : {}} />
          </div>
        </details>
      </div>

      {!ctx.memberId && (
        <Card>
          <p>You do not have a member record in this department, so there is no schedule to show.</p>
        </Card>
      )}
      {ctx.memberId && !hasAnything && (
        <Card>
          <p>No shifts scheduled for {title}.</p>
        </Card>
      )}

      {ctx.memberId && (
        <>
          <div className="hidden md:block">
            <table className="w-full table-fixed border-collapse text-sm">
              <caption className="pb-2 text-left font-semibold">My schedule, {title}</caption>
              <thead>
                <tr>
                  {weekdays.map((w) => (
                    <th key={w} scope="col" className="border border-line bg-surface p-2 text-left font-semibold">{w}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeks.map((week, wi) => (
                  <tr key={wi}>
                    {week.map((d, di) => (
                      <td key={di} className="h-24 border border-line p-2 align-top">
                        {d && (
                          <>
                            <span className="flex justify-between text-xs text-muted">
                              <span>{Number(d.slice(8))}</span>
                              {platoonOf(d) && <span data-platoon={d} title={platoonWord}>{platoonOf(d)}</span>}
                            </span>
                            {(byDate.get(d) ?? []).map((s) => (
                              <div key={s.id} data-shift="" data-date={s.date} data-kelly={s.kelly ? '' : undefined} className="mt-1 rounded border border-line p-1">
                                <ShiftBody s={s} tenantTz={tenantTz} />
                              </div>
                            ))}
                            {(chipsByDate.get(d) ?? []).map((c) => <ChipBody key={c.id} c={c} />)}
                          </>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-4 md:hidden">
            {shifts.length > 0 && (
              <ul aria-label={`Shifts in ${title}`} className="space-y-3">
                {shifts.map((s) => (
                  <li key={s.id} className="rounded-lg border border-line bg-surface p-4">
                    <span className="block text-sm text-muted">{dayLabel(s.date)}{platoonOf(s.date) ? ` · ${platoonOf(s.date)}` : ''}</span>
                    <ShiftBody s={s} tenantTz={tenantTz} />
                  </li>
                ))}
              </ul>
            )}
            {chips.length > 0 && (
              <ul aria-label={`Other items in ${title}`} className="space-y-3">
                {[...chips].sort((a, b) => a.date.localeCompare(b.date)).map((c) => (
                  <li key={c.id} className="rounded-lg border border-line bg-surface p-4">
                    <span className="block text-sm text-muted">{dayLabel(c.date)} · {LAYER_LABEL[c.layer]}</span>
                    <span className="block font-semibold">{c.title}</span>
                    <span className="block text-muted">{c.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
