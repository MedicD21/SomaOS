import { localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadTrainingSetup, profileEditorInitial } from '@/server/training/setup';
import { loadWizardProgress } from '@/server/wizard-progress';
import { TrainingSetupWizard, type TrainingSetupWizardContext } from './training-setup-wizard';

/** Guided training setup. Each step embeds the training admin forms, so it saves through the same server actions. */
export default async function TrainingSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('training')) return <Forbidden reason="training is not enabled for this department" />;
  const d = check(ctx, 'training.course.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const today = localDateOf(new Date(), ctx.tenant.timezone);
  const c = await withCtxDb(ctx, (tx) => loadTrainingSetup(tx, today));
  const context: TrainingSetupWizardContext = {
    ...c,
    editInitial: Object.fromEntries(c.profileKeys.map((k) => [k.key, profileEditorInitial(c.profiles.find((p) => p.key === k.key)!)])),
  };
  const saved = await loadWizardProgress(ctx, 'training-setup');
  return <TrainingSetupWizard context={context} saved={saved} />;
}
