import Link from 'next/link';
import { AdminOverview, type OverviewAction } from '@/components/admin-overview';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadSogOverview } from '@/server/documents/admin';
import { loadDocumentPolicy } from '@/server/module-policies';

const KIND: Record<string, string> = { sog: 'SOG', policy: 'Policy' };

/** SOGs and policies: what is published, who has read it, and a guided way to publish the next one. */
export default async function SogAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('documents')) return <Forbidden reason="documents is not enabled for this department" />;
  if (!hasAny(ctx, 'documents.publish') && !hasAny(ctx, 'sog.assign') && !hasAny(ctx, 'sog.report')) {
    return <Forbidden reason="documents.publish, sog.assign or sog.report is required" />;
  }
  const canPublish = check(ctx, 'documents.publish').allowed && check(ctx, 'documents.manage').allowed;
  const data = await withCtxDb(ctx, async (tx) => ({ sogs: await loadSogOverview(tx), policy: await loadDocumentPolicy(tx) }));
  const published = data.sogs.filter((x) => x.label).length;
  const reading = data.sogs.filter((x) => x.assigned > 0);
  const outstanding = reading.reduce((n, x) => n + (x.assigned - x.acknowledged), 0);
  const next: OverviewAction[] = [
    ...(canPublish ? [{ href: '/admin/documents/publish', label: 'Publish a SOG', primary: true }] : []),
    ...(!data.policy.saved && check(ctx, 'documents.manage').allowed ? [{ href: '/admin/documents/setup', label: 'Set numbering and reading rules' }] : []),
    { href: '/sogs', label: 'Required reading' },
  ];

  return (
    <div className="space-y-6">
      <AdminOverview
        title="SOGs"
        what="Standard operating guidelines and policies. Publishing a SOG is guided: upload it, number it, set the version and choose who must read it."
        facts={[
          { label: 'SOGs and policies', value: `${data.sogs.length} (${published} published)` },
          { label: 'Open required reading', value: reading.length ? `${reading.length}, ${outstanding} acknowledgements outstanding` : 'None' },
        ]}
        next={next}
      />
      <section aria-labelledby="sog-list" className="space-y-3">
        <h2 id="sog-list" className="text-lg font-semibold">SOGs and policies</h2>
        {data.sogs.length === 0 ? <p className="text-muted">None yet.</p> : (
          <ul aria-label="SOGs and policies" className="space-y-2">
            {data.sogs.map((x) => (
              <li key={x.id} className="rounded-lg border border-line bg-surface p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link className="font-medium underline" href={`/documents/${x.id}`}>{x.number ? `${x.number} ` : ''}{x.title}</Link>
                  <span className="text-sm text-muted">{KIND[x.kind]}</span>
                </div>
                <p className="text-sm">
                  {x.label ? `Version ${x.label}${x.effectiveFrom ? `, effective ${x.effectiveFrom}` : ''}` : 'Not published yet'}
                  {x.drafts > 0 ? ` · ${x.drafts} draft${x.drafts === 1 ? '' : 's'}` : ''}
                  {x.assigned > 0 ? ` · ${x.acknowledged} of ${x.assigned} read${x.dueOn ? `, due ${x.dueOn}` : ''}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
