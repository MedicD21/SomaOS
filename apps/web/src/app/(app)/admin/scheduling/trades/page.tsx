import Link from 'next/link';
import { describeTradeRules } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadTradeRules } from '@/server/scheduling/trade-rules';
import { RecordNoShowForm, VoidNoShowForm, type NoShowCandidate } from './forms';

type NoShowRow = { id: string; member: string; charged: string; hours: string; occurred: string; note: string; bank: string | null; voided: boolean; void_reason: string | null };

/** Trade rules (set through the wizard) and no-shows on traded shifts. */
export default async function TradesAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return <Forbidden reason="Scheduling is not enabled for this department." />;
  const canConfig = check(ctx, 'scheduling.config.manage');
  const canRoster = check(ctx, 'scheduling.roster.edit');
  if (!canConfig.allowed && !canRoster.allowed) return <Forbidden reason={canConfig.reason} />;
  const tz = ctx.tenant.timezone;

  const data = await withCtxDb(ctx, async (tx) => {
    const rules = await loadTradeRules(tx);
    const banks = [...(await tx<{ id: string; label: string }[]>`select id, label from leave_banks`)];
    // Traded shifts that have started in the last 60 days and have no open no-show (RLS: trades the caller may see).
    const candidates = canRoster.allowed
      ? [...(await tx<NoShowCandidate[]>`
          select t.id as "tradeId", a.id as "assignmentId",
                 to_char(lower(a.during) at time zone ${tz}, 'Dy DD Mon YYYY HH24:MI') || ' · ' || m.first_name || ' ' || m.last_name as label
          from shift_trades t
          join shift_assignments a on a.id in (t.requester_assignment_id, t.counterparty_assignment_id)
          join members m on m.id = a.member_id
          where t.status = 'approved' and lower(a.during) <= now() and lower(a.during) > now() - interval '60 days'
            and not exists (select 1 from trade_no_shows n where n.assignment_id = a.id and n.voided_at is null)
          order by lower(a.during) desc limit 200`)]
      : [];
    const noShows = [...(await tx<NoShowRow[]>`
      select n.id, m.first_name || ' ' || m.last_name as member, c.first_name || ' ' || c.last_name as charged, n.hours::text as hours,
             to_char(n.occurred_at at time zone ${tz}, 'Dy DD Mon YYYY') as occurred, n.note, b.label as bank,
             n.voided_at is not null as voided, n.void_reason
      from trade_no_shows n join members m on m.id = n.member_id join members c on c.id = n.charged_member_id
      left join leave_banks b on b.id = n.bank_id
      order by n.occurred_at desc limit 100`)];
    return { rules, banks, candidates, noShows };
  });
  const lines = describeTradeRules(data.rules, (id) => data.banks.find((b) => b.id === id)?.label ?? 'an archived bank');

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Trades</h1>
      <p className="text-sm text-muted">
        Rules a shift trade must meet. They are checked when a trade is requested and again when it is accepted; a trade that
        breaks one is refused with the reason.
      </p>

      <Card title="Trade rules">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
        {canConfig.allowed && (
          <p className="mt-4">
            <Link className="inline-flex min-h-11 items-center font-medium underline" href="/admin/scheduling/trades/setup">
              Set up trade rules step by step
            </Link>
          </p>
        )}
      </Card>

      {canRoster.allowed && (
        <Card title="Record a no-show">
          {data.candidates.length === 0 ? (
            <p className="text-sm">No traded shifts in the last 60 days are waiting for a no-show to be recorded.</p>
          ) : (
            <RecordNoShowForm candidates={data.candidates} />
          )}
        </Card>
      )}

      <Card title="No-shows">
        {data.noShows.length === 0 ? (
          <p className="text-sm">No no-shows recorded.</p>
        ) : (
          <ul className="space-y-3">
            {data.noShows.map((n) => (
              <li key={n.id} className="space-y-2 border-b border-line pb-3 text-sm last:border-0">
                <p>
                  <span className="font-medium">{n.occurred}: {n.member}</span> did not show ({Number(n.hours)} h).{' '}
                  {n.bank ? `Charged to ${n.charged}'s ${n.bank} bank, unpaid.` : 'No leave charged.'} {n.note}
                </p>
                {n.voided ? (
                  <p className="text-muted">Voided: {n.void_reason}</p>
                ) : (
                  canRoster.allowed && <VoidNoShowForm id={n.id} label={`${n.member}, ${n.occurred}`} />
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
