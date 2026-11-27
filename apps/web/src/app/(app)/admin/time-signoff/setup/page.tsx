import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { loadSignoffPolicy } from '@/server/timesheets';
import { loadWizardProgress } from '@/server/wizard-progress';
import { TimeSignoffWizard, type TimeSignoffContext } from './time-signoff-wizard';

/** Guided setup of pay-period time sign-off; starts from the policy in force when there is one. */
export default async function TimeSignoffSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  const d = check(ctx, 'pay.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const policy = await withCtxDb(ctx, (tx) => loadSignoffPolicy(tx));
  const context: TimeSignoffContext = {
    current: policy && {
      attestation: policy.attestation,
      steps: policy.steps,
      deadlineDays: policy.deadlineDays,
      remindersEnabled: policy.remindersEnabled,
      reminderEveryDays: policy.reminderEveryDays,
      closeMode: policy.closeMode,
      closeRequires: policy.closeRequires,
    },
    terms: { station: t(ctx, 'station', 'Station') },
  };
  const saved = await loadWizardProgress(ctx, 'time-signoff-setup');
  return <TimeSignoffWizard context={context} saved={saved} />;
}
