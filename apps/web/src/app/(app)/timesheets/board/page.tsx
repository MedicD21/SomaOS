import Link from 'next/link';
import { addDays, localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { payPeriodFor } from '@/server/pay/load';
import { STATUS_LABEL, fmtDay, fmtHours, loadBoard, loadSignoffPolicy, type SheetStatus } from '@/server/timesheets';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ORDER: SheetStatus[] = ['not_signed', 'returned', 'pending', 'approved'];

/**
 * Who has signed, who is waiting for approval and who has not started, for one pay period. Payroll and
 * department-wide approvers see everyone with time in the period; covering approvers see their members.
 */
export default async function SignoffBoardPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  if (!(['timesheet.approve', 'pay.view', 'pay.manage'] as const).some((p) => hasAny(ctx, p))) {
    return <Forbidden reason="timesheet.approve or pay.view is required" />;
  }
  const today = localDateOf(new Date(), ctx.tenant.timezone);
  // Default to the most recently ended period: that is the one being signed.
  const date = ISO.test(sp.start ?? '') ? sp.start! : today;
  const data = await withCtxDb(ctx, async (tx) => {
    let period = await payPeriodFor(tx, date);
    if (!period) return null;
    if (!sp.start && addDays(period.endExclusive, -1) > today) period = (await payPeriodFor(tx, addDays(period.start, -1))) ?? period;
    return {
      period,
      policy: await loadSignoffPolicy(tx),
      rows: await loadBoard(tx, period),
      prev: await payPeriodFor(tx, addDays(period.start, -1)),
      next: await payPeriodFor(tx, period.endExclusive),
    };
  });
  if (!data) return <Card title="Sign-off status"><p>No pay rules are approved yet, so there are no pay periods.</p></Card>;

  const { period, policy, rows, prev, next } = data;
  const last = addDays(period.endExclusive, -1);
  const deadline = policy ? addDays(last, policy.deadlineDays) : null;
  const counts = new Map(ORDER.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const sorted = [...rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Sign-off status</h1>
      <p className="text-lg">{fmtDay(period.start)} – {fmtDay(last)}</p>
      <div className="flex flex-wrap gap-3">
        {prev && <Link href={`/timesheets/board?start=${prev.start}`} className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Previous period</Link>}
        {next && <Link href={`/timesheets/board?start=${next.start}`} className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Next period</Link>}
      </div>
      {!policy ? (
        <p>Time sign-off is not set up yet.</p>
      ) : (
        <p className="text-sm text-muted">
          Due {fmtDay(deadline!)}.{' '}
          {policy.closeMode === 'block' ? `Payroll cannot close this period until every sheet is ${policy.closeRequires}.`
            : policy.closeMode === 'warn' ? `Payroll is warned at close about sheets not yet ${policy.closeRequires}.`
            : 'Closing payroll does not check sign-off.'}
        </p>
      )}
      <dl aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {ORDER.map((s) => (
          <div key={s} className="rounded-lg border border-line bg-surface p-3">
            <dt className="text-sm text-muted">{STATUS_LABEL[s]}</dt>
            <dd className="text-2xl font-bold">{counts.get(s)}</dd>
          </div>
        ))}
      </dl>
      {rows.length === 0 ? (
        <p>Nobody you can see has time in this period.</p>
      ) : (
        <ul aria-label="Members" className="space-y-2">
          {sorted.map((r) => (
            <li key={r.memberId} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-line bg-surface p-3">
              <span>
                <span className="block font-semibold">{r.name}</span>
                <span className="text-sm text-muted">{r.records} record{r.records === 1 ? '' : 's'} · {fmtHours(r.hours)}{r.proposedChanges ? ` · ${r.proposedChanges} with different hours` : ''}</span>
              </span>
              <span className="text-sm font-medium">
                {STATUS_LABEL[r.status]}
                {r.status === 'pending' && r.nextStep ? ` (step ${r.approvals + 1} of ${r.stepsTotal}: ${r.nextStep})` : ''}
                {r.status === 'returned' && r.returnComment ? `: ${r.returnComment}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
