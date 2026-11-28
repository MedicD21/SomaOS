import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadRenewalMembers, loadRenewals } from '@/server/training/ce';
import { STATUS_LABEL, STATUS_ORDER } from '@/server/training/ce-resolve';
import { RenewalCard, StatusChip } from './renewal-card';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['lapsed', 'at_risk', 'due_soon', 'on_track', 'met'] as const;

/**
 * Renewals: the caller's own CE progress per credential, and (for compliance viewers) a table of everyone in their
 * scope, filterable by station, status and "expiring within N days".
 */
export default async function RenewalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('training')) return <Forbidden reason="training is not enabled for this department" />;
  const officer = hasAny(ctx, 'training.compliance.view');
  if (!officer && !hasAny(ctx, 'training.session.view')) return <Forbidden reason="training.session.view is required" />;

  const unitId = sp.unit && UUID.test(sp.unit) ? sp.unit : null;
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? sp.status! : null;
  const within = sp.within && /^\d{1,4}$/.test(sp.within) ? Number(sp.within) : null;

  const data = await withCtxDb(ctx, async (tx) => {
    const mine = ctx.memberId ? await loadRenewals(tx, ctx.tenant.timezone, [ctx.memberId]) : null;
    if (!officer) return { mine, all: null, members: [], units: [] };
    const members = await loadRenewalMembers(tx, unitId);
    const all = await loadRenewals(tx, ctx.tenant.timezone, members.map((m) => m.id));
    const units = [...(await tx<{ id: string; name: string }[]>`select id, name from org_units order by path`)];
    return { mine, all, members, units };
  });

  const names = new Map(data.members.map((m) => [m.id, m.name]));
  const rows = (data.all?.renewals ?? [])
    .filter((r) => !status || r.result.status === status)
    .filter((r) => within === null || (r.result.daysToExpiry !== null && r.result.daysToExpiry <= within))
    .sort((a, b) => (STATUS_ORDER[a.result.status] ?? 9) - (STATUS_ORDER[b.result.status] ?? 9)
      || (a.result.daysToExpiry ?? 1e9) - (b.result.daysToExpiry ?? 1e9) || (names.get(a.memberId) ?? '').localeCompare(names.get(b.memberId) ?? ''));
  const mine = data.mine?.renewals ?? [];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">CE renewals</h1>
      <p className="text-muted">
        Continuing education for each credential you hold, counted from completed classes automatically. Each renewal&apos;s window runs from the
        credential&apos;s issue date to its expiry.
      </p>

      <section aria-labelledby="my-renewals" className="space-y-4">
        <h2 id="my-renewals" className="text-xl font-semibold">My renewals</h2>
        {mine.length === 0
          ? <p className="text-muted">None of your credentials has a renewal profile yet.</p>
          : mine.map((r) => <RenewalCard key={`${r.credential.credentialId}-${r.profile.key}`} r={r} labels={data.mine!.bucketLabels} classes={data.mine!.classes} headingLevel={3} />)}
        {ctx.memberId && mine.length > 0 && (
          <p><Link className="underline" href={`/training/renewals/${ctx.memberId}`}>My full audit trail and exports</Link></p>
        )}
      </section>

      {officer && (
        <section aria-labelledby="everyone" className="space-y-4">
          <h2 id="everyone" className="text-xl font-semibold">Everyone in my scope</h2>
          <form method="get" aria-label="Filter renewals" className="flex flex-wrap items-end gap-3">
            <label className="block text-sm font-medium">
              Station
              <select name="unit" defaultValue={unitId ?? ''} className="mt-1 block min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg">
                <option value="">All in my scope</option>
                {data.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Status
              <select name="status" defaultValue={status ?? ''} className="mt-1 block min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg">
                <option value="">Any</option>
                {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Expiring within (days)
              <input name="within" type="number" min={0} max={9999} defaultValue={within ?? ''} className="mt-1 block min-h-11 w-32 rounded-md border border-line bg-surface px-3 py-2 text-fg" />
            </label>
            <button type="submit" className="min-h-11 rounded-md border border-line px-4 text-sm">Apply</button>
          </form>
          {rows.length === 0 ? <p>Nothing to show.</p> : (
            <ul aria-label="Renewals" className="space-y-2">
              {rows.map((r) => (
                <li key={`${r.memberId}-${r.credential.credentialId}-${r.profile.key}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3">
                  <div>
                    <Link className="font-medium underline" href={`/training/renewals/${r.memberId}`}>{names.get(r.memberId) ?? 'Member'}</Link>
                    <span className="block text-sm text-muted">
                      {r.credential.typeLabel} · {r.result.total.earned} of {r.result.total.required ?? '?'} h · expires {r.credential.expiresOn ?? 'never'}
                      {r.provisional ? ' · profile not approved' : ''}
                    </span>
                  </div>
                  <StatusChip status={r.result.status} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
