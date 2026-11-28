import { toCsv } from '@soma/importers';
import { getRequestContext, withCtxDb } from '@/server/context';
import { loadBatch } from '@/server/imports';
import { ROW_LABEL } from '../../status';

/**
 * Per-row result report for one import: the original cells plus the result, details and record id.
 * RLS limits it to holders of the import's permission. Every cell goes through toCsv, which defuses
 * spreadsheet formulas, because the cells came from an untrusted file.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const { batchId } = await params;
  const ctx = await getRequestContext();
  const out = await withCtxDb(ctx, async (tx) => {
    const batch = await loadBatch(tx, batchId);
    if (!batch) return null;
    const rows = await tx<{ row_number: number; status: string; message: string | null; entity_id: string | null; cells: string[] }[]>`
      select row_number, status, message, entity_id, cells from import_rows where batch_id = ${batchId} order by row_number`;
    return { batch, rows };
  });
  if (!out) return new Response('Not found', { status: 404 });
  const csv = toCsv([
    ['Row', 'Result', 'Details', 'Record id', ...out.batch.headers],
    ...out.rows.map((r) => [r.row_number, ROW_LABEL[r.status] ?? r.status, r.message, r.entity_id, ...r.cells]),
  ]);
  const name = out.batch.file_name.replace(/\.(csv|txt)$/i, '').replace(/[^\w.-]/g, '_').slice(0, 80);
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}-import-report.csv"`,
      'cache-control': 'no-store',
    },
  });
}
