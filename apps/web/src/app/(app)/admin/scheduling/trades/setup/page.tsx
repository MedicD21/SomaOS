import { localDateOf } from '@soma/schedule-engine';
import { tradeRulesToWizard } from '@soma/validators';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { loadTradeRules } from '@/server/scheduling/trade-rules';
import { loadWizardProgress } from '@/server/wizard-progress';
import { TradeRulesWizard, type TradeRulesContext } from './trade-rules-wizard';

/** Guided trade rules: one rule per step, a live preview, then one save. */
export default async function TradeRulesSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return <Forbidden reason="Scheduling is not enabled for this department." />;
  const d = check(ctx, 'scheduling.config.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => ({
    rules: await loadTradeRules(tx),
    banks: [...(await tx<{ value: string; label: string }[]>`select id as value, label from leave_banks where archived_at is null order by label`)],
    members: [...(await tx<{ value: string; label: string }[]>`
      select id as value, last_name || ', ' || first_name as label from members where status <> 'separated'
      order by last_name, first_name limit 2000`)],
  }));
  const context: TradeRulesContext = {
    banks: data.banks,
    members: data.members,
    initial: tradeRulesToWizard(data.rules),
    today: localDateOf(new Date(), ctx.tenant.timezone),
    terms: { members: t(ctx, 'members', 'Members'), member: t(ctx, 'member', 'Member') },
  };
  const saved = await loadWizardProgress(ctx, 'trade-rules');
  return (
    <div className="space-y-4">
      <TradeRulesWizard context={context} saved={saved} />
    </div>
  );
}
