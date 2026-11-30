import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext } from '@/server/context';
import { loadInventorySetupContext } from '@/server/inventory/setup-context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { InventoryWizard } from '../../inventory/setup/inventory-wizards';

/** Guided asset setup: asset types, then maintenance types and schedules. */
export default async function AssetSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.asset.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const context = await loadInventorySetupContext(ctx);
  const saved = await loadWizardProgress(ctx, 'asset-setup');
  return <InventoryWizard which="asset-setup" context={context} saved={saved} exitHref="/admin/assets" />;
}
