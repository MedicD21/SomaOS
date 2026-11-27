import Link from 'next/link';
import { addDays } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { fmtDay, fmtHours, loadApprovalQueue } from '@/server/timesheets';
import { DecisionList, RecordsList, recordWhat } from '../records-list';
import { DecideForm } from './decide-form';

/** Signed time sheets waiting for a step the caller may take (the database decides who may act). */
export default async function TimeSheetApprovalsPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  if (!hasAny(ctx, 'timesheet.approve')) return <Forbidden reason="timesheet.approve is required" />;
  const queue = await withCtxDb(ctx, (tx) => loadApprovalQueue(tx));
  const tz = ctx.tenant.timezone;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Time sheets to approve</h1>
      <p className="text-muted">
        Check each record against what the member says. Approve, return it with a comment so they can fix and sign again,
        or correct hours yourself (the original record and the member&apos;s answer are kept). You never approve your own
        time sheet, and each step needs a different person.
      </p>
      <Link href="/timesheets/board" className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Sign-off status board</Link>
      {queue.length === 0 ? (
        <p>Nothing is waiting for you.</p>
      ) : (
        <ul aria-label="Time sheets awaiting approval" className="space-y-4">
          {queue.map((q) => {
            const lines = new Map(q.lines.map((l) => [l.key, l]));
            return (
              <li key={q.submissionId} className="space-y-4 rounded-lg border border-line bg-surface p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-semibold">{q.member}</h2>
                  <span>{fmtDay(q.periodStart)} – {fmtDay(addDays(q.periodEnd, -1))}</span>
                </div>
                <p className="text-sm text-muted">
                  Signed {fmtDay(q.signedAt.slice(0, 10))} as {q.signedName} · {fmtHours(q.records.reduce((s, r) => s + r.hours, 0))} ·
                  {q.proposedChanges ? ` ${q.proposedChanges} record${q.proposedChanges === 1 ? '' : 's'} with different hours` : ' every record verified'} ·
                  step {q.approvals + 1} of {q.stepsTotal}: {q.nextStep}
                </p>
                <DecisionList decisions={q.decisions} />
                <RecordsList records={q.records} lines={q.lines} decisions={q.decisions} tz={tz} label={`Records for ${q.member}`} />
                <DecideForm
                  submissionId={q.submissionId}
                  step={q.nextStep}
                  idPrefix={`d-${q.submissionId.slice(0, 8)}`}
                  records={q.records.map((r) => {
                    const l = lines.get(r.key);
                    return { key: r.key, label: `${fmtDay(r.workDate)} ${recordWhat(r)} · ${fmtHours(r.hours)}`, hours: r.hours, proposed: l && !l.verified ? Number(l.hours) : null };
                  })}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
