import { CUSTODY_COUNT_FREQUENCY_LABEL } from '@soma/validators';
import { TestModeNotice } from '@/app/(app)/custody/subnav';
import { AdminOverview } from '@/components/admin-overview';
import { Forbidden } from '@/components/forbidden';
import { loadCustodyPolicy } from '@/server/module-policies';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadCsItems, loadCsLocations, loadCsLots, loadMembersLite, loadUnits } from '@/server/custody/catalog';
import { AddItemForm, AddLocationForm, AddLotForm, ArchiveLocationForm, ArchiveLotForm, RecallForm } from './forms';

export default async function CustodyAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('custody')) return <Forbidden reason="custody is not enabled for this department" />;
  if (!hasAny(ctx, 'custody.manage')) return <Forbidden reason="custody.manage is required" />;

  const data = await withCtxDb(ctx, async (tx) => ({
    items: await loadCsItems(tx),
    lots: await loadCsLots(tx),
    locations: await loadCsLocations(tx, true),
    units: await loadUnits(tx),
    members: await loadMembersLite(tx),
    policy: await loadCustodyPolicy(tx),
  }));
  const activeItems = data.items.filter((i) => !i.archived).map((i) => ({ id: i.id, label: `${i.name} (${i.unit})` }));

  return (
    <div className="space-y-6">
      <TestModeNotice />
      <AdminOverview
        title="Custody"
        what="Controlled-substance custody: where medications are kept, which medications and lots you track, and your department's count, witness and seal rules. Nothing is deleted: archive a lot or location once it holds nothing."
        facts={[
          { label: 'Locations', value: String(data.locations.filter((l) => !l.archived).length) },
          { label: 'Medications', value: String(activeItems.length) },
          { label: 'Counted', value: data.policy.saved ? CUSTODY_COUNT_FREQUENCY_LABEL[data.policy.policy.counts.frequency] : 'Rules not set up' },
          { label: 'Drug boxes sealed', value: data.policy.saved ? (data.policy.policy.seals.drugBoxesSealed ? 'Yes' : 'No') : 'Rules not set up' },
        ]}
        next={[{ href: '/admin/custody/setup', label: data.policy.saved ? 'Change custody setup' : 'Set up controlled substances', primary: true }]}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Add medication"><AddItemForm /></Card>
        {activeItems.length > 0 && <Card title="Add lot"><AddLotForm items={activeItems} /></Card>}
        <Card title="Add custody location"><AddLocationForm units={data.units.map((u) => ({ id: u.id, label: u.name }))} members={data.members.map((m) => ({ id: m.id, label: m.name }))} /></Card>
      </div>

      <section aria-labelledby="lots">
        <h2 id="lots" className="mb-3 text-lg font-semibold">Medications and lots</h2>
        {data.lots.length === 0 ? <p>No lots yet.</p> : (
          <ul aria-label="Lots" className="space-y-3">
            {data.lots.map((l) => (
              <li key={l.id} className="rounded-lg border border-line bg-surface p-4">
                <p className="font-medium">{l.itemName} · lot {l.lotNo} <span className="text-sm font-normal text-muted">expires {l.expiresOn}</span></p>
                {l.recalled && <p className="text-sm font-semibold text-danger">Recalled{l.recallNote ? `: ${l.recallNote}` : ''}</p>}
                {l.archived && <p className="text-sm text-muted">Archived</p>}
                {!l.archived && !l.recalled && <details className="mt-2"><summary className="cursor-pointer text-sm underline">Recall this lot</summary><div className="mt-2"><RecallForm lotId={l.id} label={`${l.itemName} lot ${l.lotNo}`} /></div></details>}
                {!l.archived && <ArchiveLotForm id={l.id} label={`${l.itemName} lot ${l.lotNo}`} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="locs">
        <h2 id="locs" className="mb-3 text-lg font-semibold">Locations</h2>
        {data.locations.length === 0 ? <p>No locations yet.</p> : (
          <ul aria-label="Custody locations" className="space-y-3">
            {data.locations.map((l) => (
              <li key={l.id} className="rounded-lg border border-line bg-surface p-4">
                <p className="font-medium">{l.name} <span className="text-sm font-normal text-muted">{l.unitName} · {l.kind.replace('_', ' ')}{l.memberName ? ` · ${l.memberName}` : ''}</span></p>
                {l.archived ? <p className="text-sm text-muted">Archived</p> : <ArchiveLocationForm id={l.id} label={l.name} />}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
