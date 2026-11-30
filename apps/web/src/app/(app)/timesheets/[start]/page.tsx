import Link from 'next/link';
import { addDays, localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import {
  STATUS_LABEL, fmtDay, loadSheet, loadSheetRecords, loadSignoffPolicy, memberPayPeriod,
} from '@/server/timesheets';
import { DecisionList, RecordsList, recordCategory, recordDetail, recordWhat } from '../records-list';
import { SignWizard, type SignContext } from './sign-wizard';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** One pay period of the caller's own time: the guided sign-off when it is due, otherwise what was signed. */
export default async function TimeSheetPage({ params }: { params: Promise<{ start: string }> }) {
  const { start } = await params;
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  if (!hasAny(ctx, 'timesheet.sign') || !ctx.memberId) return <Forbidden reason="timesheet.sign is required" />;
  const memberId = ctx.memberId;
  const tz = ctx.tenant.timezone;
  const today = localDateOf(new Date(), tz);

  const data = ISO.test(start)
    ? await withCtxDb(ctx, async (tx) => {
        const period = await memberPayPeriod(tx, memberId, start);
        if (!period || period.start !== start) return null;
        const [me] = await tx<{ name: string }[]>`select first_name || ' ' || last_name as name from members where id = ${memberId}`;
        return {
          period,
          policy: await loadSignoffPolicy(tx),
          records: await loadSheetRecords(tx, memberId, period),
          sheet: await loadSheet(tx, memberId, period),
          name: me?.name ?? '',
        };
      })
    : null;
  if (!data) {
    return (
      <Card title="Time sheet">
        <p>That is not the start of one of your pay periods.</p>
        <p className="mt-2"><Link className="underline" href="/timesheets">Back to my time sheets</Link></p>
      </Card>
    );
  }

  const { period, policy, records, sheet } = data;
  const last = addDays(period.endExclusive, -1);
  const label = `${fmtDay(period.start)} – ${fmtDay(last)}`;
  const canSign = policy !== null && today >= last && (sheet.status === 'not_signed' || sheet.status === 'returned');

  if (canSign) {
    const context: SignContext = {
      start: period.start,
      periodLabel: label,
      records: records.map((r) => ({
        key: r.key, day: fmtDay(r.workDate), what: recordWhat(r), category: recordCategory(r), hours: r.hours, detail: recordDetail(r, tz),
      })),
      attestation: policy.attestation,
      approvers: policy.steps.map((s) => s.label),
      memberName: data.name,
      returnComment: sheet.returnComment,
    };
    return (
      <div className="space-y-4">
        <p className="text-lg">{label}</p>
        {sheet.status === 'returned' && (
          <p role="alert" className="rounded-md border border-danger p-3">Your time sheet was returned: {sheet.returnComment}. Review it and sign again.</p>
        )}
        <SignWizard context={context} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Time sheet</h1>
      <p className="text-lg">{label}</p>
      {!policy && <p>Time sign-off is not set up for your department yet.</p>}
      {policy && sheet.status === 'not_signed' && <p>You can review and sign this time sheet from {fmtDay(last)}, the last day of the period.</p>}
      {sheet.latest && (
        <Card title={STATUS_LABEL[sheet.status]}>
          <p className="mb-3 text-sm text-muted">
            Signed {fmtDay(sheet.latest.signedAt.slice(0, 10))} as {sheet.latest.signedName}.
            {sheet.status === 'pending' && sheet.nextStep ? ` Waiting for: ${sheet.nextStep}.` : ''}
          </p>
          <DecisionList decisions={sheet.latest.decisions} />
          <div className="mt-4"><RecordsList records={sheet.latest.records} lines={sheet.latest.lines} decisions={sheet.latest.decisions} tz={tz} label="Records as signed" /></div>
        </Card>
      )}
      {!sheet.latest && (
        <section aria-labelledby="records-h" className="space-y-3">
          <h2 id="records-h" className="text-lg font-semibold">Your records so far</h2>
          <RecordsList records={records} lines={[]} decisions={[]} tz={tz} label="Time records" />
        </section>
      )}
      <Link className="underline" href="/timesheets">Back to my time sheets</Link>
    </div>
  );
}
