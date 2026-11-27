import { Forbidden } from '@/components/forbidden';
import { TestModeNotice } from '@/app/(app)/custody/subnav';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadCsItems, loadCsLocations, loadCsLots, loadMembersLite, loadUnits } from '@/server/custody/catalog';
import { loadCustodyPolicy } from '@/server/module-policies';
import { loadWizardProgress } from '@/server/wizard-progress';
import { CustodySetupWizard, type CustodySetupContext } from './custody-setup-wizard';

/** Controlled-substance setup: locations → drug catalogue → count schedule → witness rules → seal rules → review. */
export default async function CustodySetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('custody')) return <Forbidden reason="custody is not enabled for this department" />;
  const d = check(ctx, 'custody.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => ({
    items: await loadCsItems(tx),
    lots: await loadCsLots(tx),
    locations: await loadCsLocations(tx, false),
    units: await loadUnits(tx),
    members: await loadMembersLite(tx),
    policy: (await loadCustodyPolicy(tx)).policy,
  }));
  const context: CustodySetupContext = {
    locations: data.locations.map((l) => ({ id: l.id, name: l.name, kind: l.kind, unit: l.unitName })),
    items: data.items.filter((i) => !i.archived).map((i) => ({
      id: i.id,
      label: `${i.name} (${i.unit})`,
      lots: data.lots.filter((l) => l.itemId === i.id && !l.archived).map((l) => `${l.lotNo}, expires ${l.expiresOn}`),
    })),
    units: data.units.map((u) => ({ id: u.id, label: u.name })),
    members: data.members.map((m) => ({ id: m.id, label: m.name })),
    policy: data.policy,
  };
  const saved = await loadWizardProgress(ctx, 'custody-setup');
  return (
    <div className="space-y-4">
      <TestModeNotice />
      <CustodySetupWizard context={context} saved={saved} />
    </div>
  );
}
