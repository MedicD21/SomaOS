import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { NewFormWizard } from './new-form-wizard';

/**
 * The guided new-form wizard. Its directory name contains a dash, which a form key cannot, so it
 * never shadows /admin/form-definitions/[key].
 */
export default async function NewFormPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('forms')) return <Forbidden reason="forms is not enabled for this department" />;
  const d = check(ctx, 'forms.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const keys = await withCtxDb(ctx, (tx) => tx<{ key: string }[]>`select distinct key from form_definitions limit 2000`);
  const saved = await loadWizardProgress(ctx, 'new-form');
  return <NewFormWizard context={{ existingKeys: keys.map((k) => k.key) }} saved={saved} />;
}
