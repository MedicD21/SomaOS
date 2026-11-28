import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { fmtDay, loadSignoffPolicy } from '@/server/timesheets';

const MODE = { off: 'Closing payroll does not check sign-off.', warn: 'Payroll is warned and may close anyway', block: 'Payroll cannot close' } as const;

/** The time sign-off policy in force, with a link to the guided setup that changes it. */
export default async function TimeSignoffAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  const d = check(ctx, 'pay.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const policy = await withCtxDb(ctx, (tx) => loadSignoffPolicy(tx));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Time sign-off</h1>
      <p className="text-muted">
        At the end of each pay period every member with time reviews each record (start, stop, unit, position, pay code or
        leave type, worked or time off, hours), confirms it or proposes different hours with a note, and signs your statement.
        Approvers then approve, return or correct it in order.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/admin/time-signoff/setup" className="inline-flex min-h-11 items-center rounded-md bg-brand px-4 text-sm font-semibold text-on-brand">
          {policy ? 'Change time sign-off' : 'Set up time sign-off'}
        </Link>
        <Link href="/timesheets/board" className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm">Sign-off status board</Link>
      </div>
      {!policy ? (
        <Card><p>Not set up yet. Until it is, members are not asked to sign and payroll close does not check sign-off.</p></Card>
      ) : (
        <Card title={`In force (version ${policy.version}, saved ${fmtDay(policy.createdAt.slice(0, 10))})`}>
          <dl className="space-y-3">
            <div><dt className="text-sm text-muted">Statement</dt><dd className="whitespace-pre-line">{policy.attestation}</dd></div>
            <div>
              <dt className="text-sm text-muted">Approval</dt>
              <dd>{policy.steps.length ? policy.steps.map((s, i) => `${i + 1}. ${s.label} (${s.scope === 'covering' ? 'officer over the member' : 'department-wide'})`).join(' → ') : 'None: signing is final'}</dd>
            </div>
            <div><dt className="text-sm text-muted">Due</dt><dd>{policy.deadlineDays} day(s) after the period ends</dd></div>
            <div><dt className="text-sm text-muted">Reminders</dt><dd>{policy.remindersEnabled ? `Every ${policy.reminderEveryDays} day(s) from the period's last day` : 'Off'}</dd></div>
            <div>
              <dt className="text-sm text-muted">Payroll close</dt>
              <dd>{policy.closeMode === 'off' ? MODE.off : `${MODE[policy.closeMode]} until every sheet is ${policy.closeRequires}.`}</dd>
            </div>
          </dl>
        </Card>
      )}
    </div>
  );
}
