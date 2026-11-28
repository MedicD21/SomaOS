import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadRenewalMembers, loadRenewals } from '@/server/training/ce';
import { RenewalCard } from '../renewal-card';
import { OverrideForm } from '../override-form';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One member's renewals with the full audit trail: every class in each window, its evidence (instructor, who marked
 * attendance and when, corrections), where its hours went and why, and every administrator override with its reason.
 * Exports to CSV and PDF per renewal.
 */
export default async function MemberRenewalsPage({ params }: { params: Promise<{ memberId: string }> }) {
  const { memberId } = await params;
  if (!UUID.test(memberId)) notFound();
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('training')) return <Forbidden reason="training is not enabled for this department" />;
  if (!hasAny(ctx, 'training.compliance.view') && !hasAny(ctx, 'training.session.view')) return <Forbidden reason="training.session.view is required" />;

  const data = await withCtxDb(ctx, async (tx) => {
    const visible = await loadRenewalMembers(tx, null);
    const member = visible.find((m) => m.id === memberId);
    if (!member) return null;
    const renewals = await loadRenewals(tx, ctx.tenant.timezone, [memberId]);
    const buckets = [...(await tx<{ key: string; label: string; kind: string }[]>`select key, label, kind from ce_buckets where archived_at is null order by label`)];
    return { member, renewals, buckets };
  });
  if (!data) return <Forbidden reason="you can only see renewals for members in your scope" />;

  const { renewals: d, member } = data;
  const canOverride = memberId !== ctx.memberId
    && ctx.grants.some((g) => g.permission === 'training.attendance.manage' && g.scope.kind === 'department');
  const components = data.buckets.filter((b) => b.kind === 'component');
  const topics = data.buckets.filter((b) => b.kind === 'topic');
  const lbl = (k: string) => d.bucketLabels[k] ?? k;
  const classById = new Map(d.classes.map((c) => [c.enrollmentId, c]));

  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/training/renewals">All renewals</Link></p>
      <h1 className="text-2xl font-bold">CE renewals: {member.name}</h1>
      {d.renewals.length === 0 && <p className="text-muted">No credential of this member has a renewal profile.</p>}

      {d.renewals.map((r) => {
        const base = `/training/renewals/${memberId}/export?profile=${encodeURIComponent(r.profile.key)}&credential=${r.credential.credentialId}`;
        const history = d.overrides.filter((o) => o.profileKey === r.profile.key);
        return (
          <div key={`${r.credential.credentialId}-${r.profile.key}`} className="space-y-4">
            <RenewalCard r={r} labels={d.bucketLabels} classes={d.classes} />
            <section aria-label={`Audit trail: ${r.credential.typeLabel}`} className="space-y-3 rounded-lg border border-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Audit trail: {r.credential.typeLabel}</h2>
                <div className="flex flex-wrap gap-2">
                  <a className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm" href={`${base}&format=csv`}>Download CSV</a>
                  <a className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm" href={`${base}&format=pdf`}>Download PDF</a>
                </div>
              </div>
              {r.result.credits.length === 0 ? <p className="text-muted">No classes recorded.</p> : (
                <ol aria-label={`Credits for ${r.credential.typeLabel}`} className="space-y-3">
                  {r.result.credits.map((cr) => {
                    const c = classById.get(cr.credit.id);
                    return (
                      <li key={cr.credit.id} className="rounded-md border border-line p-3 text-sm">
                        <p className="font-medium">{cr.credit.date} · {cr.credit.title} · {cr.credit.hours} h attended</p>
                        <p className="text-muted">
                          {c?.courseLabel}{c?.courseNumber ? ` · course #${c.courseNumber}` : ''}{c?.deliveryFormat ? ` · format ${c.deliveryFormat}` : ''}
                          {' · '}instructor {c?.instructorName ?? 'not recorded'} · marked by {c?.markedByName} on {c?.markedAt.slice(0, 10)}
                          {c && c.corrections > 0 ? ` · corrected ${c.corrections} time${c.corrections === 1 ? '' : 's'}` : ''}
                          {c?.note ? ` · note: ${c.note}` : ''}
                        </p>
                        <ul className="mt-1 list-disc pl-5">
                          {cr.lines.map((l, i) => (
                            <li key={i}>
                              {l.hours} h → {lbl(l.component)}{l.topic ? ` / ${lbl(l.topic)}` : ''}
                              {l.via === 'overflow' ? ` (extra hours from ${lbl(l.from ?? '')})` : l.via === 'override' ? ' (administrator override)' : ' (course credit)'}
                            </li>
                          ))}
                          {cr.notCounted.map((n, i) => <li key={`n${i}`}>{n.hours} h not counted: {n.reason}</li>)}
                        </ul>
                        {canOverride && cr.inWindow && (
                          <details className="mt-2">
                            <summary className="cursor-pointer underline">Change how this class counts</summary>
                            <OverrideForm enrollmentId={cr.credit.id} profileKey={r.profile.key} classLabel={`${cr.credit.title} on ${cr.credit.date}`} components={components} topics={topics} />
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
              {history.length > 0 && (
                <div>
                  <h3 className="font-semibold">Changes by administrators</h3>
                  <ul className="list-disc pl-5 text-sm">
                    {history.map((o) => (
                      <li key={o.id}>
                        {o.createdAt.slice(0, 10)} · {o.createdByName} · {classById.get(o.enrollmentId)?.sessionTitle ?? 'class'}:{' '}
                        {o.action === 'assign' ? `counted as ${o.lines.map((l) => `${l.hours ?? 'all'} h ${lbl(l.component)}${l.topic ? ` / ${lbl(l.topic)}` : ''}`).join(', ')}` : o.action === 'exclude' ? 'excluded' : 'back to course credit'}
                        {' '}· {o.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        );
      })}
    </div>
  );
}
