import Link from 'next/link';
import { describeHolidayRule, holidaysBetween, type HolidayDateRule, type ObservedRule, type PayRules } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { listRuleVersions } from '@/server/pay/rules';
import { ArchiveHolidayForm } from './forms';

type Row = { id: string; key: string; label: string; rule: HolidayDateRule; observed: ObservedRule; hours: number; archived: boolean };

/** The department's holiday calendar (plain list). Adding goes through the holiday wizard. */
export default async function HolidaysPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  const d = check(ctx, 'pay.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => {
    const rows = await tx<Row[]>`
      select id, key, label, rule, observed, hours::float8 as hours, archived_at is not null as archived
      from holidays order by archived_at nulls first, sort, label`;
    const groups = await tx<{ key: string; label: string }[]>`select key, label from employee_groups where archived_at is null order by label`;
    const policies: { group: string; policy: PayRules['holidays'] | undefined; status: string }[] = [];
    for (const g of groups) {
      const versions = await listRuleVersions(tx, g.key);
      const v = versions.find((x) => x.status === 'draft') ?? versions.find((x) => x.status === 'approved' && x.toDate === null);
      policies.push({ group: g.label, policy: (v?.payload as PayRules | undefined)?.holidays, status: v ? (v.status === 'draft' ? 'draft' : 'approved') : 'no rules' });
    }
    return { rows: [...rows], policies };
  });

  const year = new Date().getUTCFullYear();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Holidays</h1>
      <p className="text-muted">The holidays on your department calendar. Each employee group’s pay rules decide whether a holiday is paid or taken as comp time.</p>
      <p><Link href="/admin/holidays/new" className="font-medium underline">Add a holiday</Link></p>

      <Card title="Calendar">
        {data.rows.length === 0 ? (
          <p className="text-sm text-muted">No holidays yet.</p>
        ) : (
          <ul aria-label="Holidays" className="space-y-3">
            {data.rows.map((h) => {
              const next = h.archived ? [] : holidaysBetween([{ key: h.key, label: h.label, rule: h.rule, observed: h.observed, hours: h.hours }], `${year}-01-01`, `${year + 2}-01-01`);
              return (
                <li key={h.id}>
                  <span className="font-medium">{h.label}</span> <code className="text-sm text-muted">{h.key}</code>
                  <span className="text-sm text-muted"> · {h.hours} h · {describeHolidayRule(h.rule, h.observed)}</span>
                  {h.archived && <span className="ml-2 text-sm text-muted">(archived)</span>}
                  {next.length > 0 && <p className="text-sm">Observed: {next.map((n) => n.observed).join(', ')}</p>}
                  <details><summary className="cursor-pointer text-sm underline">Manage {h.label}</summary><ArchiveHolidayForm id={h.id} label={h.label} archived={h.archived} /></details>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="How holidays are paid">
        <ul aria-label="Holiday pay by group" className="space-y-1 text-sm">
          {data.policies.map((p) => (
            <li key={p.group}>
              <span className="font-medium">{p.group}</span> ({p.status}):{' '}
              {p.policy
                ? `${p.policy.defaultElection === 'comp' ? 'comp time' : 'paid'} by default under "${p.policy.payCode}", ${p.policy.compFactor} comp hours per holiday hour; a choice counts ${p.policy.electionWindow.kind === 'pay_period' ? 'until the holiday’s pay period ends' : `for ${p.policy.electionWindow.days} days after the holiday`}.`
                : 'holidays are not credited by these rules.'}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm"><Link href="/admin/pay" className="underline">Change it in the pay rules</Link></p>
      </Card>
    </div>
  );
}
