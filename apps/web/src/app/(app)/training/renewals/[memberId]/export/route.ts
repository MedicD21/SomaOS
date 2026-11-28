import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { renderPdf, type PdfLine } from '@/server/pdf';
import { loadRenewalMembers, loadRenewals } from '@/server/training/ce';
import { STATUS_LABEL, renewalAuditCsv, type Renewal } from '@/server/training/ce-resolve';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The audit sheet for one renewal as CSV or PDF. Only members the caller may see (the database decides). */
export async function GET(req: Request, { params }: { params: Promise<{ memberId: string }> }): Promise<Response> {
  const { memberId } = await params;
  const url = new URL(req.url);
  const profileKey = url.searchParams.get('profile') ?? '';
  const credentialId = url.searchParams.get('credential') ?? '';
  const format = url.searchParams.get('format') === 'pdf' ? 'pdf' : 'csv';
  if (!UUID.test(memberId) || !UUID.test(credentialId)) return new Response('Not found', { status: 404 });
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('training') || (!hasAny(ctx, 'training.compliance.view') && !hasAny(ctx, 'training.session.view'))) {
    return new Response('Forbidden', { status: 403 });
  }
  const data = await withCtxDb(ctx, async (tx) => {
    const member = (await loadRenewalMembers(tx, null)).find((m) => m.id === memberId);
    if (!member) return null;
    return { member, d: await loadRenewals(tx, ctx.tenant.timezone, [memberId]) };
  });
  if (!data) return new Response('Forbidden', { status: 403 });
  const r = data.d.renewals.find((x) => x.profile.key === profileKey && x.credential.credentialId === credentialId);
  if (!r) return new Response('Not found', { status: 404 });
  const label = (k: string) => data.d.bucketLabels[k] ?? k;
  const file = `ce-renewal-${data.member.name.replace(/[^A-Za-z0-9]+/g, '-')}-${r.profile.key}`.toLowerCase();

  if (format === 'csv') {
    return new Response(renewalAuditCsv(r, data.member.name, data.d.classes, data.d.overrides, label), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${file}.csv"` },
    });
  }
  const pdf = renderPdf(pdfLines(r, data.member.name, data.d, label), `${data.member.name} - ${r.credential.typeLabel} - printed ${data.d.today}`);
  return new Response(pdf as BodyInit, { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${file}.pdf"` } });
}

function pdfLines(r: Renewal, name: string, d: Awaited<ReturnType<typeof loadRenewals>>, label: (k: string) => string): PdfLine[] {
  const res = r.result;
  const byId = new Map(d.classes.map((c) => [c.enrollmentId, c]));
  const out: PdfLine[] = [
    { text: `CE renewal audit: ${name}`, bold: true, size: 14 },
    { text: `${r.credential.typeLabel}${r.credential.number ? ` #${r.credential.number}` : ''} - issued ${r.credential.issuedOn}, expires ${r.credential.expiresOn ?? 'never'}` },
    { text: `Profile: ${r.profile.label}, version ${r.profile.version} (${r.provisional ? 'NOT APPROVED - figures unverified' : `approved; source: ${r.profile.sourceRef ?? ''}`})` },
    { text: `Status: ${STATUS_LABEL[res.status]} - ${res.total.earned} of ${res.total.required ?? '?'} h${res.daysToExpiry === null ? '' : ` - ${res.daysToExpiry} days to expiry`}` },
    { text: 'Progress', bold: true, size: 11, gapBefore: 8 },
    ...res.components.flatMap((c): PdfLine[] => [
      { text: `${c.label}: ${c.earned} of ${c.required ?? '?'} h${c.met ? ' (done)' : c.remaining ? ` (${c.remaining} h short)` : ''}` },
      ...c.topics.map((t) => ({ text: `    ${t.label}: ${t.earned} of ${t.required ?? '?'} h${t.met ? ' (done)' : ''}` })),
    ]),
    { text: 'Credits', bold: true, size: 11, gapBefore: 8 },
  ];
  for (const cr of res.credits) {
    const c = byId.get(cr.credit.id);
    out.push({ text: `${cr.credit.date}  ${cr.credit.title} (${c?.courseLabel ?? ''}${c?.courseNumber ? ` #${c.courseNumber}` : ''}${c?.deliveryFormat ? `, ${c.deliveryFormat}` : ''}) - ${cr.credit.hours} h attended`, bold: true, gapBefore: 4 });
    out.push({ text: `    Evidence: instructor ${c?.instructorName ?? 'not recorded'}; attendance marked by ${c?.markedByName ?? ''} at ${c?.markedAt ?? ''}${c && c.corrections > 0 ? `; corrected ${c.corrections} time(s)` : ''}` });
    for (const l of cr.lines) {
      out.push({ text: `    ${l.hours} h -> ${label(l.component)}${l.topic ? ` / ${label(l.topic)}` : ''} (${l.via === 'overflow' ? `extra hours from ${label(l.from ?? '')}` : l.via === 'override' ? 'administrator override' : 'course credit'})` });
    }
    for (const n of cr.notCounted) out.push({ text: `    ${n.hours} h not counted: ${n.reason}` });
  }
  const history = d.overrides.filter((o) => o.profileKey === r.profile.key);
  if (history.length) {
    out.push({ text: 'Changes by administrators', bold: true, size: 11, gapBefore: 8 });
    for (const o of history) out.push({ text: `${o.createdAt.slice(0, 16).replace('T', ' ')}  ${o.createdByName}: ${o.action} ${byId.get(o.enrollmentId)?.sessionTitle ?? ''} - ${o.reason}` });
  }
  return out;
}
