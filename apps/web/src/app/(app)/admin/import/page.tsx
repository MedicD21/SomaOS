import Link from 'next/link';
import { CSV_LIMITS } from '@soma/importers';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { availableTargets } from '@/server/imports';
import { loadWizardProgress } from '@/server/wizard-progress';
import { ImportWizard, type ImportContext } from './import-wizard';
import { STATUS_LABEL } from './status';

type Batch = { id: string; target: string; file_name: string; status: string; row_count: number; created_at: Date };

/** The CSV import wizard and recent imports. Each target needs its own permission (department-wide). */
export default async function ImportPage() {
  const ctx = await getRequestContext();
  const targets = availableTargets(ctx);
  if (targets.length === 0) return <Forbidden reason="Importing needs a department-wide permission to manage members, credentials, training courses or inventory items." />;

  const { templates, batches } = await withCtxDb(ctx, async (tx) => ({
    // RLS shows only templates and imports for targets whose permission the caller holds.
    templates: await tx<{ id: string; target: string; name: string; mapping: Record<string, string> }[]>`
      select id, target, name, mapping from import_templates where archived_at is null order by name`,
    batches: await tx<Batch[]>`
      select id, target, file_name, status, row_count, created_at from import_batches
      where status <> 'draft' or created_by = auth.uid() order by created_at desc limit 20`,
  }));
  const keys = new Set(targets.map((t) => t.key));
  const context: ImportContext = {
    targets: targets.map((t) => ({
      key: t.key, label: t.label, description: t.description, matchHelp: t.matchHelp, matchAnyOf: [...(t.matchAnyOf ?? [])],
      fields: t.fields.map((f) => ({ key: f.key, label: f.label, required: !!f.required, hint: f.hint ?? null, aliases: [...f.aliases] })),
    })),
    templates: templates.filter((t) => keys.has(t.target)).map((t) => ({ ...t })),
    maxMb: CSV_LIMITS.maxBytes / 1024 / 1024,
    maxRows: CSV_LIMITS.maxRows,
  };
  // Progress is saved for holders of the wizard's registry permission; others can still import, without resume.
  const persist = hasAny(ctx, 'admin.members.view');
  const saved = persist ? await loadWizardProgress(ctx, 'csv-import') : null;
  const label = (k: string) => targets.find((t) => t.key === k)?.label ?? k;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Import from a spreadsheet</h1>
      <ImportWizard context={context} saved={saved} persist={persist} />
      <Card title="Recent imports">
        {batches.length === 0 ? (
          <p className="text-sm text-muted">No imports yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr><th scope="col" className="py-2 pr-3">File</th><th scope="col" className="py-2 pr-3">Kind</th><th scope="col" className="py-2 pr-3">Rows</th><th scope="col" className="py-2 pr-3">Status</th><th scope="col" className="py-2">Started</th></tr></thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className="border-t border-line">
                    <td className="py-2 pr-3"><Link className="underline" href={`/admin/import/${b.id}`}>{b.file_name}</Link></td>
                    <td className="py-2 pr-3">{label(b.target)}</td>
                    <td className="py-2 pr-3">{b.row_count}</td>
                    <td className="py-2 pr-3">{STATUS_LABEL[b.status] ?? b.status}</td>
                    <td className="py-2">{b.created_at.toISOString().slice(0, 16).replace('T', ' ')} UTC</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
