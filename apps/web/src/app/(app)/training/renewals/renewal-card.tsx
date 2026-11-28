import type { ClassCreditRow, Renewal } from '@/server/training/ce-resolve';
import { STATUS_LABEL } from '@/server/training/ce-resolve';

const STATUS_STYLE: Record<string, string> = {
  met: 'border-line',
  on_track: 'border-line',
  due_soon: 'border-warning',
  at_risk: 'border-danger',
  lapsed: 'border-danger',
};

export function StatusChip({ status }: { status: string }) {
  return <span className={`inline-block rounded-full border-2 px-2 py-0.5 text-sm font-medium ${STATUS_STYLE[status] ?? 'border-line'}`}>{STATUS_LABEL[status] ?? status}</span>;
}

/** A progress bar with its numbers in text (the bar itself is decoration). */
function Bar({ label, earned, required }: { label: string; earned: number; required: number | null }) {
  const pct = required === null || required === 0 ? (earned > 0 ? 100 : 0) : Math.min(100, Math.round((earned / required) * 100));
  const done = required !== null && earned >= required;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span>{earned} of {required === null ? '? (blank, unverified)' : `${required}`} h{done ? ' · done' : ''}</span>
      </div>
      <div aria-hidden="true" className="h-3 w-full overflow-hidden rounded-full border border-line">
        <div className={`h-full ${done ? 'bg-fg' : 'bg-brand'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

const days = (n: number | null) => {
  if (n === null) return 'Never expires';
  if (n < 0) return `Expired ${-n} day${n === -1 ? '' : 's'} ago`;
  if (n === 0) return 'Expires today';
  return `${n} day${n === 1 ? '' : 's'} to expiry`;
};

/**
 * One renewal: days to expiry, a bar per component and topic, what is still needed, which classes counted where and
 * the next booked classes that will count.
 */
export function RenewalCard({ r, labels, classes, headingLevel = 2 }: {
  r: Renewal; labels: Record<string, string>; classes: ClassCreditRow[]; headingLevel?: 2 | 3;
}) {
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const res = r.result;
  const lbl = (k: string) => labels[k] ?? k;
  const byId = new Map(classes.map((c) => [c.enrollmentId, c]));
  const needed = [
    ...(res.total.required !== null && res.total.remaining > 0 ? [`${res.total.remaining} h in total`] : []),
    ...res.components.flatMap((c) => [
      ...(c.remaining > 0 ? [`${c.remaining} h ${c.label}`] : []),
      ...c.topics.filter((t) => t.remaining > 0).map((t) => `${t.remaining} h ${t.label} (in ${c.label})`),
    ]),
  ];
  const counted = res.credits.filter((c) => c.counted > 0);
  return (
    <section aria-label={`${r.credential.typeLabel}: ${r.profile.label}`} className="space-y-4 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <H className="text-lg font-semibold">{r.credential.typeLabel}</H>
          <p className="text-sm text-muted">
            {r.profile.label} (version {r.profile.version}) · window {res.windowStart} to {res.windowEnd ?? 'no expiry'}
            {r.credential.number ? ` · #${r.credential.number}` : ''}
          </p>
        </div>
        <div className="text-right">
          <StatusChip status={res.status} />
          <p className="mt-1 text-sm font-medium">{days(res.daysToExpiry)}</p>
        </div>
      </div>

      {(r.provisional || res.unverified) && (
        <p role="note" className="rounded-md border border-warning bg-warning/10 p-2 text-sm">
          {r.profile.isExample ? 'This is an EXAMPLE profile. ' : ''}
          {r.provisional ? 'Not approved yet: ' : ''}
          {res.unverified ? 'some required hours are blank, so this progress cannot be confirmed.' : 'figures may still change.'}
        </p>
      )}

      <div className="space-y-3">
        <Bar label="Total" earned={res.total.earned} required={res.total.required} />
        {res.components.map((c) => (
          <div key={c.key} className="space-y-2">
            <Bar label={c.label} earned={c.earned} required={c.required} />
            {c.topics.length > 0 && (
              <ul aria-label={`${c.label} topics`} className="flex flex-wrap gap-2 pl-2">
                {c.topics.map((t) => (
                  <li key={t.key} className="rounded-md border border-line px-2 py-0.5 text-sm">
                    {t.label}: {t.earned} of {t.required ?? '?'} h{t.met ? ' · done' : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>

      <div>
        <H className="font-semibold">Still needed</H>
        {res.status === 'met' ? <p>Nothing: every requirement is complete.</p>
          : needed.length === 0 ? <p className="text-muted">Nothing that can be checked until the blank figures are filled in.</p>
            : <ul className="list-disc pl-5">{needed.map((n) => <li key={n}>{n}</li>)}</ul>}
      </div>

      <div>
        <H className="font-semibold">Classes that counted</H>
        {counted.length === 0 ? <p className="text-muted">No CE classes in this window yet.</p> : (
          <ul aria-label={`Classes counted for ${r.credential.typeLabel}`} className="space-y-1 text-sm">
            {counted.map((c) => (
              <li key={c.credit.id}>
                <span className="font-medium">{c.credit.date} · {c.credit.title}</span>
                {byId.get(c.credit.id)?.courseLabel ? ` (${byId.get(c.credit.id)!.courseLabel})` : ''}:{' '}
                {c.lines.map((l) => `${l.hours} h ${lbl(l.component)}${l.topic ? ` / ${lbl(l.topic)}` : ''}${l.via === 'overflow' ? ' (extra hours)' : l.via === 'override' ? ' (set by an administrator)' : ''}`).join(', ')}
              </li>
            ))}
          </ul>
        )}
      </div>

      {r.planned.length > 0 && res.status !== 'met' && (
        <div>
          <H className="font-semibold">Booked classes that will count</H>
          <ul className="list-disc pl-5 text-sm">{r.planned.map((p) => <li key={p.sessionId}>{p.startsOn} · {p.sessionTitle} ({p.hours} h)</li>)}</ul>
        </div>
      )}
    </section>
  );
}
