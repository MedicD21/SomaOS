import Link from 'next/link';
import { importTarget } from '@soma/importers';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, withCtxDb } from '@/server/context';
import { availableTargets, loadBatch } from '@/server/imports';
import { ROW_LABEL, STATUS_LABEL } from '../status';
import { BatchActions, Refresher } from './batch-actions';

type Row = { row_number: number; status: string; message: string | null };
type Info = { counts: Record<string, number>; error: string | null; created_at: Date; finished_at: Date | null; undone_at: Date | null };

const SHOWN = 500;

/** One import: progress (refreshes while it runs), the per-row results, the report and undo. */
export default async function ImportBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  const ctx = await getRequestContext();
  const data = await withCtxDb(ctx, async (tx) => {
    const batch = await loadBatch(tx, batchId);
    if (!batch) return null;
    const [info] = await tx<Info[]>`select counts, error, created_at, finished_at, undone_at from import_batches where id = ${batchId}`;
    const rows = await tx<Row[]>`
      select row_number, status, message from import_rows where batch_id = ${batchId}
      order by (status in ('created', 'skipped', 'undone')), row_number limit ${SHOWN}`;
    return { batch, info: info!, rows };
  });
  if (!data) return <Forbidden reason="That import was not found, or you do not hold the permission it needs." />;
  const { batch, info, rows } = data;
  const target = importTarget(batch.target);
  const canAct = !!target && availableTargets(ctx).includes(target);
  const busy = ['queued', 'running', 'undoing'].includes(batch.status);

  return (
    <div className="space-y-6">
      <p><Link href="/admin/import" className="underline">← Imports</Link></p>
      <h1 className="text-2xl font-bold">{batch.file_name}</h1>
      <Refresher active={busy} />
      <Card title={`${target?.label ?? batch.target}: ${STATUS_LABEL[batch.status] ?? batch.status}`}>
        <div className="space-y-3" aria-live="polite">
          <p className="text-sm">{batch.row_count} rows. Started {info.created_at.toISOString().slice(0, 16).replace('T', ' ')} UTC.</p>
          {Object.keys(info.counts).length > 0 && (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {Object.entries(info.counts).map(([k, n]) => (
                <div key={k} className="rounded-md border border-line p-3">
                  <dt className="text-sm text-muted">{ROW_LABEL[k] ?? k}</dt>
                  <dd className="text-2xl font-semibold">{n}</dd>
                </div>
              ))}
            </dl>
          )}
          {info.error && <p role="alert" className="text-sm text-danger">{info.error}</p>}
          {busy && <p className="text-sm text-muted">This page updates by itself while the import runs.</p>}
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          {batch.status !== 'draft' && (
            <a href={`/admin/import/${batch.id}/report`} className="inline-flex min-h-11 items-center rounded-md border border-line px-4 py-2 text-sm font-semibold">
              Download the report (CSV)
            </a>
          )}
          {canAct && <BatchActions batchId={batch.id} status={batch.status} mine={batch.created_by === ctx.userId} />}
        </div>
      </Card>
      <Card title="Rows">
        <p className="mb-2 text-sm text-muted">Problems and failures first. {batch.row_count > SHOWN ? `Showing ${SHOWN} of ${batch.row_count}; the report has every row.` : ''}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th scope="col" className="py-2 pr-3">Row</th><th scope="col" className="py-2 pr-3">Result</th><th scope="col" className="py-2">Details</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.row_number} className="border-t border-line">
                  <td className="py-2 pr-3">{r.row_number}</td>
                  <td className={`py-2 pr-3 ${['failed', 'invalid'].includes(r.status) ? 'text-danger' : ''}`}>{ROW_LABEL[r.status] ?? r.status}</td>
                  <td className="py-2">{r.message ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
