import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext } from '@/server/context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { HolidayWizard } from './holiday-wizard';

/** Add a holiday to the department calendar, step by step. */
export default async function NewHolidayPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return <Forbidden reason="pay is not enabled for this department" />;
  const d = check(ctx, 'pay.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const saved = await loadWizardProgress(ctx, 'holiday-setup');
  return <HolidayWizard context={{ thisYear: new Date().getUTCFullYear() }} saved={saved} />;
}
