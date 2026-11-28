import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext } from '@/server/context';
import { loadInventorySetupContext } from '@/server/inventory/setup-context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { InventoryWizard } from '../../inventory/setup/inventory-wizards';

/** Guided checklist setup: build checklists, then schedule them per unit type. */
export default async function ChecklistSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.check.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const context = await loadInventorySetupContext(ctx);
  const saved = await loadWizardProgress(ctx, 'checklist-setup');
  return <InventoryWizard which="checklist-setup" context={context} saved={saved} exitHref="/admin/checklists" />;
}
