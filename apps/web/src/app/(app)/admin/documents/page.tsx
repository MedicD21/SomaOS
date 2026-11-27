import { formatDocNumber } from '@soma/validators';
import { AdminOverview, type OverviewAction } from '@/components/admin-overview';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadAudienceChoices, loadFolderTree } from '@/server/documents/admin';
import { describeAudience, loadDocumentPolicy } from '@/server/module-policies';

/** Document library overview: what is set up and what to do next. */
export default async function DocumentLibraryAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('documents')) return <Forbidden reason="documents is not enabled for this department" />;
  const d = check(ctx, 'documents.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const canPublish = check(ctx, 'documents.publish').allowed;

  const data = await withCtxDb(ctx, async (tx) => {
    const [counts] = await tx<{ docs: number; published: number }[]>`
      select count(*)::int as docs,
             count(*) filter (where exists (select 1 from document_versions v where v.document_id = d.id and v.status = 'published'))::int as published
      from documents d where d.archived_at is null`;
    return { folders: await loadFolderTree(tx), counts: counts!, policy: await loadDocumentPolicy(tx), choices: await loadAudienceChoices(tx) };
  });
  const { policy, saved } = data.policy;
  const names = {
    units: new Map(data.choices.units.map((o) => [o.value, o.label])),
    roles: new Map(data.choices.roles.map((o) => [o.value, o.label])),
    ranks: new Map(data.choices.ranks.map((o) => [o.value, o.label])),
    shifts: new Map(data.choices.shifts.map((o) => [o.value, o.label])),
  };
  const restricted = data.folders.filter((f) => f.viewPermission).length;
  const next: OverviewAction[] = [
    { href: '/admin/documents/setup', label: saved ? 'Change library setup' : 'Set up the library', primary: !saved },
    ...(canPublish ? [{ href: '/admin/documents/publish', label: 'Publish a document or SOG', primary: saved }] : []),
    { href: '/documents', label: 'Open the library' },
  ];

  return (
    <div className="space-y-6">
      <AdminOverview
        title="Document library"
        what="The department's folders of policies, SOGs and reference documents. Each document keeps every version; members acknowledge the ones they must read."
        facts={[
          { label: 'Folders', value: `${data.folders.length}${restricted ? ` (${restricted} limited)` : ''}` },
          { label: 'Documents', value: `${data.counts.docs} (${data.counts.published} published)` },
          { label: 'Numbering', value: saved ? formatDocNumber(policy.numbering, policy.numbering.series[0]?.code ?? '3', '4') : 'Not set up' },
          { label: 'Must read new SOGs', value: saved ? `${describeAudience(policy.ack.audience, names)}, within ${policy.ack.dueDays} days` : 'Not set up' },
        ]}
        next={next}
      />
      {data.folders.length > 0 && (
        <section aria-labelledby="folders" className="space-y-2">
          <h2 id="folders" className="text-lg font-semibold">Folders</h2>
          <ul aria-label="Folders" className="space-y-1">
            {data.folders.map((f) => (
              <li key={f.id} className="rounded-md border border-line px-3 py-2 text-sm">
                {f.path}{f.viewPermission && <span className="ml-2 text-muted">limited to {f.viewPermission}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
