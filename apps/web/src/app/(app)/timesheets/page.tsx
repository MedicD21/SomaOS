import Link from 'next/link';
import { addDays, localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { STATUS_LABEL, fmtDay, loadSheet, loadSignoffPolicy, recentPeriods, type SheetStatus } from '@/server/timesheets';

/** The caller's recent pay periods and where each time sheet stands. */
export default async function TimeSheetsPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  const canSign = hasAny(ctx, 'timesheet.sign') && ctx.memberId !== null;
  const canApprove = hasAny(ctx, 'timesheet.approve');
  const canBoard = canApprove || hasAny(ctx, 'pay.view') || hasAny(ctx, 'pay.manage');
  if (!canSign && !canBoard) return <Forbidden reason="timesheet.sign is required" />;
  const today = localDateOf(new Date(), ctx.tenant.timezone);
  const memberId = ctx.memberId;

  const data = await withCtxDb(ctx, async (tx) => {
    const policy = await loadSignoffPolicy(tx);
    if (!canSign || !memberId) return { policy, periods: [] };
    const periods = await recentPeriods(tx, memberId, today, 4);
    const rows: { start: string; last: string; status: SheetStatus; nextStep: string | null }[] = [];
    for (const p of periods) {
      const s = await loadSheet(tx, memberId, p);
      rows.push({ start: p.start, last: addDays(p.endExclusive, -1), status: s.status, nextStep: s.nextStep });
    }
    return { policy, periods: rows };
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Time sheets</h1>
      <p className="text-muted">
        At the end of each pay period, check every time record, confirm the hours or say what was different, and sign.
        {data.policy?.steps.length ? ` It then goes to ${data.policy.steps.map((s) => s.label).join(', then ')} for approval.` : ''}
      </p>
      {(canApprove || canBoard) && (
        <div className="flex flex-wrap gap-3">
          {canApprove && <Link href="/timesheets/approvals" className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Time sheets to approve</Link>}
          <Link href="/timesheets/board" className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Sign-off status board</Link>
        </div>
      )}
      {!data.policy && <p>Time sign-off is not set up for your department yet.</p>}
      {canSign && data.policy && (
        data.periods.length === 0 ? (
          <p>No pay periods yet: payroll has not approved pay rules.</p>
        ) : (
          <ul aria-label="My pay periods" className="space-y-3">
            {data.periods.map((p) => {
              const due = today >= p.last && (p.status === 'not_signed' || p.status === 'returned');
              return (
                <li key={p.start} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-4">
                  <span>
                    <span className="block font-semibold">{fmtDay(p.start)} – {fmtDay(p.last)}</span>
                    <span className="text-sm text-muted">
                      {today < p.last && p.status === 'not_signed' ? 'In progress' : STATUS_LABEL[p.status]}
                      {p.status === 'pending' && p.nextStep ? ` · waiting for ${p.nextStep}` : ''}
                    </span>
                  </span>
                  <Link href={`/timesheets/${p.start}`} className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm font-semibold">
                    {due ? (p.status === 'returned' ? 'Review and sign again' : 'Review and sign') : 'View'}
                  </Link>
                </li>
              );
            })}
          </ul>
        )
      )}
    </div>
  );
}
