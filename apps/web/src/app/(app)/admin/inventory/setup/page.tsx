import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext } from '@/server/context';
import { loadInventorySetupContext } from '@/server/inventory/setup-context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { InventoryWizard } from './inventory-wizards';

/** Guided inventory setup; each step embeds the admin forms for that section, so it saves through the same actions. */
export default async function InventorySetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.stock.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const context = await loadInventorySetupContext(ctx);
  const saved = await loadWizardProgress(ctx, 'inventory-setup');
  return <InventoryWizard which="inventory-setup" context={context} saved={saved} exitHref="/admin/inventory" />;
}
