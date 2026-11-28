'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ChecklistItem } from '@soma/validators';
import { Wizard, type SavedProgress, type StepProps, type WizardDefinition, type WizardStep } from '@/components/wizard';
import { AddAssetTypeForm } from '../../../assets/forms';
import { SaveChecklistForm } from '../../../checks/forms';
import {
  CabinetTypeForm, ChecklistScheduleForm, KitTypeForm, MaintenanceScheduleForm, MaintenanceTypeForm, RemoveScheduleForm, ReorderLevelForm,
  UnitTypeCabinetsForm,
} from '../../../inventory/depth-forms';
import { AddItemForm, AddLocationForm } from '../../../inventory/forms';

type Opt = { id: string; label: string };
type Line = { item: string; par: number };

/** Loaded by each wizard page on every render (src/server/inventory/setup-context.ts), so lists refresh after each save. */
export type InventorySetupContext = {
  can: { stock: boolean; check: boolean; asset: boolean };
  locations: (Opt & { kind: string })[];
  items: Opt[];
  units: Opt[];
  assetTypes: (Opt & { category: string })[];
  unitTypes: { id: string; label: string; cabinetIds: string[] }[];
  cabinets: (Opt & { lines: Line[] })[];
  kitTypes: (Opt & { trackId: boolean; requireSeal: boolean; inspect: boolean; lines: Line[] })[];
  templates: { id: string; key: string; label: string; version: number; assetTypeId: string | null; logFailure: boolean; items: ChecklistItem[] }[];
  schedules: { id: string; templateKey: string; templateLabel: string | null; assetTypeLabel: string; frequency: string; weekday: number | null; statuses: string[] }[];
  maintenanceTypes: Opt[];
  maintenanceSchedules: { id: string; assetTypeLabel: string; typeLabel: string; kind: string; intervalDays: number | null; month: number | null; day: number | null }[];
  reorderLevels: { locationId: string; itemId: string; min: number; max: number }[];
};
type P = StepProps<InventorySetupContext>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function List({ label, items, empty }: { label: string; items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {items.map((i, n) => <li key={n} className="rounded-md border border-line px-3 py-1 text-sm">{i}</li>)}
    </ul>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line p-4">
      <h3 className="mb-3 font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function Edit({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-md border border-line p-3">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">{title}</summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

// Steps --------------------------------------------------------------------------------------------

function Locations(p: P) {
  const c = p.context;
  const name = new Map(c.items.map((i) => [i.id, i.label]));
  const loc = new Map(c.locations.map((l) => [l.id, l.label]));
  return (
    <div className="space-y-4">
      <List label="Locations" items={c.locations.map((l) => `${l.label} (${l.kind})`)} empty="No locations yet." />
      <Box title="Add a location">
        <AddLocationForm parents={c.locations} units={c.units} />
      </Box>
      <p className="text-sm text-muted">Supply rooms are storerooms. After adding items (next step) you can come back to set reorder levels.</p>
      {c.locations.length > 0 && c.items.length > 0 && (
        <Box title="Supply-room reorder levels (min / max)">
          <List label="Reorder levels" items={c.reorderLevels.map((r) => `${name.get(r.itemId) ?? 'Item'} at ${loc.get(r.locationId) ?? 'location'}: min ${r.min}, max ${r.max}`)} empty="No reorder levels yet." />
          <div className="mt-3"><ReorderLevelForm locations={c.locations} items={c.items} /></div>
        </Box>
      )}
    </div>
  );
}

function Items(p: P) {
  return (
    <div className="space-y-4">
      <List label="Items" items={p.context.items.map((i) => i.label)} empty="No items yet." />
      <Box title="Add an item"><AddItemForm /></Box>
    </div>
  );
}

function UnitTypesAndCabinets(p: P) {
  const c = p.context;
  const apparatus = c.assetTypes;
  return (
    <div className="space-y-4">
      <p>Unit types are your asset types (for example <em>Ambulance - Diesel</em> or <em>Engine</em>). Cabinets are the compartments a unit type carries, each with its items and PAR.</p>
      <List label="Unit types" items={apparatus.map((t) => t.label)} empty="No asset types yet." />
      {c.can.asset && <Edit title="Add a unit type"><AddAssetTypeForm /></Edit>}
      <List label="Cabinet types" items={c.cabinets.map((cb) => `${cb.label} (${cb.lines.length} items)`)} empty="No cabinet types yet." />
      {c.items.length === 0 ? <p className="text-muted">Add items first (previous step).</p> : (
        <>
          <Box title="Add a cabinet type"><CabinetTypeForm items={c.items} /></Box>
          {c.cabinets.map((cb) => (
            <Edit key={cb.id} title={`Edit ${cb.label}`}><CabinetTypeForm items={c.items} initial={{ id: cb.id, label: cb.label, lines: cb.lines }} /></Edit>
          ))}
        </>
      )}
      {c.cabinets.length > 0 && c.unitTypes.length > 0 && (
        <Box title="Which cabinets each unit type carries">
          <div className="space-y-4">
            {c.unitTypes.map((u) => <UnitTypeCabinetsForm key={`${u.id}-${u.cabinetIds.join()}`} unitType={u} cabinets={c.cabinets} />)}
          </div>
        </Box>
      )}
    </div>
  );
}

function Kits(p: P) {
  const c = p.context;
  const flags = (k: InventorySetupContext['kitTypes'][number]) => [k.trackId && 'tracked by ID', k.requireSeal && 'sealed', k.inspect ? 'inspected' : 'verify only'].filter(Boolean).join(', ');
  return (
    <div className="space-y-4">
      <List label="Kit types" items={c.kitTypes.map((k) => `${k.label} (${flags(k)})`)} empty="No kit types yet." />
      {c.items.length === 0 ? <p className="text-muted">Add items first.</p> : (
        <>
          <Box title="Add a kit type"><KitTypeForm items={c.items} /></Box>
          {c.kitTypes.map((k) => <Edit key={k.id} title={`Edit ${k.label}`}><KitTypeForm items={c.items} initial={k} /></Edit>)}
        </>
      )}
      <p className="text-sm text-muted">Add the actual kits and assign them to units or people under <Link className="underline" href="/inventory/kits">Inventory → Kits and bags</Link>.</p>
    </div>
  );
}

function Checklists(p: P) {
  const c = p.context;
  const types = c.assetTypes.map((t) => ({ id: t.id, label: t.label }));
  return (
    <div className="space-y-4">
      <List label="Checklists" items={c.templates.map((t) => `${t.label} (v${t.version}, ${t.items.length} items)`)} empty="No checklists yet." />
      <p className="text-sm text-muted">Saving a checklist creates a new version; completed checks keep the version they answered. Multiple-choice items mark each option pass, warn or fail, and can ask for a comment.</p>
      <Box title="Add a checklist"><SaveChecklistForm types={types} /></Box>
      {c.templates.map((t) => (
        <Edit key={t.id} title={`Edit ${t.label}`}>
          <SaveChecklistForm types={types} initial={{ key: t.key, label: t.label, assetTypeId: t.assetTypeId, logFailure: t.logFailure, items: t.items }} />
        </Edit>
      ))}
    </div>
  );
}

const freqText = (s: InventorySetupContext['schedules'][number]) =>
  s.frequency === 'daily' ? 'every day' : s.frequency === 'weekly' ? `every ${WEEKDAYS[s.weekday ?? 0]}` : 'on demand';

function Schedules(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      {c.schedules.length === 0 ? <p className="text-muted">No schedules yet.</p> : (
        <ul aria-label="Checklist schedules" className="space-y-2">
          {c.schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-2 text-sm">
              <span>{s.templateLabel ?? s.templateKey} on {s.assetTypeLabel}: {freqText(s)} ({s.statuses.join(', ').replaceAll('_', ' ')})</span>
              <RemoveScheduleForm id={s.id} label={`${s.templateLabel ?? s.templateKey} on ${s.assetTypeLabel}`} kind="checklist" />
            </li>
          ))}
        </ul>
      )}
      {c.templates.length === 0 || c.assetTypes.length === 0 ? <p className="text-muted">Add a checklist and a unit type first.</p> : (
        <Box title="Schedule a checklist for a unit type">
          <ChecklistScheduleForm templates={c.templates.map((t) => ({ key: t.key, label: t.label }))} unitTypes={c.assetTypes} />
        </Box>
      )}
    </div>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function Maintenance(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <List label="Maintenance types" items={c.maintenanceTypes.map((m) => m.label)} empty="No maintenance types yet." />
      <Box title="Add a maintenance type"><MaintenanceTypeForm /></Box>
      {c.maintenanceSchedules.length > 0 && (
        <ul aria-label="Maintenance schedules" className="space-y-2">
          {c.maintenanceSchedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-2 text-sm">
              <span>{s.typeLabel} on {s.assetTypeLabel}: {s.kind === 'interval' ? `every ${s.intervalDays} days` : `every year on ${MONTHS[(s.month ?? 1) - 1]} ${s.day}`}</span>
              <RemoveScheduleForm id={s.id} label={`${s.typeLabel} on ${s.assetTypeLabel}`} kind="maintenance" />
            </li>
          ))}
        </ul>
      )}
      {c.maintenanceTypes.length > 0 && c.assetTypes.length > 0 && (
        <Box title="Schedule preventive maintenance"><MaintenanceScheduleForm assetTypes={c.assetTypes} maintenanceTypes={c.maintenanceTypes} /></Box>
      )}
    </div>
  );
}

function AssetTypes(p: P) {
  return (
    <div className="space-y-4">
      <List label="Asset types" items={p.context.assetTypes.map((t) => `${t.label} (${t.category.replace('_', ' ')})`)} empty="No asset types yet." />
      <Box title="Add an asset type"><AddAssetTypeForm /></Box>
      <p className="text-sm text-muted">Fields every asset carries (serial number, size, expiry…) are under <Link className="underline" href="/admin/custom-fields?entity=asset">Custom fields → Asset fields</Link>.</p>
    </div>
  );
}

// Step catalogue (shared by the three wizards) -------------------------------------------------------

type S = WizardStep<InventorySetupContext>;
const STEPS = {
  locations: {
    key: 'locations', title: 'Locations', description: 'Supply rooms, stations and other places stock is kept, with reorder levels.',
    help: 'Locations nest: a supply room can sit in a station. Reorder levels (min / max) put an item on the reorder list when stock falls to the minimum.',
    skipIf: (_d, c) => !c.can.stock, form: false, Component: Locations,
    summary: (_v, _d, c) => [{ label: 'Locations', value: String(c.locations.length) }, { label: 'Reorder levels', value: String(c.reorderLevels.length) }],
  },
  items: {
    key: 'items', title: 'Item catalogue', description: 'The supplies you stock, with their unit of issue.',
    skipIf: (_d, c) => !c.can.stock, form: false, Component: Items,
    summary: (_v, _d, c) => [{ label: 'Items', value: String(c.items.length) }],
  },
  units: {
    key: 'units', title: 'Unit types and cabinets', description: 'Cabinets with their items and PAR, and which unit types carry them.',
    help: 'A unit inspection counts each cabinet on the unit. Anything below PAR opens a supply request automatically.',
    skipIf: (_d, c) => !c.can.stock, form: false, Component: UnitTypesAndCabinets,
    summary: (_v, _d, c) => [{ label: 'Cabinet types', value: String(c.cabinets.length) }, { label: 'Unit types with cabinets', value: String(c.unitTypes.filter((u) => u.cabinetIds.length).length) }],
  },
  kits: {
    key: 'kits', title: 'Kit types', description: 'Bags and kits with their contents and PAR, and whether they are tracked by ID, sealed or inspected.',
    help: 'Verify confirms the kit is there (and its seal matches). Inspect counts the contents against PAR and records a new seal.',
    skipIf: (_d, c) => !c.can.stock, form: false, Component: Kits,
    summary: (_v, _d, c) => [{ label: 'Kit types', value: c.kitTypes.map((k) => k.label).join(', ') || 'None' }],
  },
  checklists: {
    key: 'checklists', title: 'Checklists', description: 'Questionnaires such as a daily truck check, with pass / fail, multiple-choice, number and text items.',
    skipIf: (_d, c) => !c.can.check, form: false, Component: Checklists,
    summary: (_v, _d, c) => [{ label: 'Checklists', value: c.templates.map((t) => t.label).join(', ') || 'None' }],
  },
  schedules: {
    key: 'schedules', title: 'Checklist schedules', description: 'Which checklists each unit type needs: daily, weekly on a day, or on demand.',
    help: 'A scheduled checklist shows as due under Checks until someone completes it for that unit in the current period.',
    skipIf: (_d, c) => !c.can.check, form: false, Component: Schedules,
    summary: (_v, _d, c) => [{ label: 'Schedules', value: String(c.schedules.length) }],
  },
  maintenance: {
    key: 'maintenance', title: 'Maintenance', description: 'Maintenance types and preventive-maintenance schedules per asset type.',
    help: 'Schedules repeat every so many days after the work was last recorded, or every year on a date. Due and overdue work is listed under Assets.',
    skipIf: (_d, c) => !c.can.asset, form: false, Component: Maintenance,
    summary: (_v, _d, c) => [{ label: 'Maintenance types', value: String(c.maintenanceTypes.length) }, { label: 'Schedules', value: String(c.maintenanceSchedules.length) }],
  },
  assetTypes: {
    key: 'asset-types', title: 'Asset types', description: 'Kinds of apparatus and equipment you track.',
    skipIf: (_d, c) => !c.can.asset, form: false, Component: AssetTypes,
    summary: (_v, _d, c) => [{ label: 'Asset types', value: c.assetTypes.map((t) => t.label).join(', ') || 'None' }],
  },
} satisfies Record<string, S>;

const finish = (message: string, href: string) => async () => ({ ok: true, message, href });

export const inventorySetupWizard: WizardDefinition<InventorySetupContext> = {
  key: 'inventory-setup',
  title: 'Inventory setup',
  description: 'Set up stock, cabinets, kits, checklists and maintenance one step at a time. Each step saves as you go; stop whenever you like.',
  steps: [STEPS.locations, STEPS.items, STEPS.units, STEPS.kits, STEPS.checklists, STEPS.schedules, STEPS.maintenance],
  review: { title: 'Review', description: 'Everything was saved as you went. Finishing marks inventory setup as done on the setup overview; you can run it again any time.', submitLabel: 'Finish inventory setup' },
  commit: finish('Inventory setup is complete.', '/admin/inventory'),
};

export const assetSetupWizard: WizardDefinition<InventorySetupContext> = {
  key: 'asset-setup',
  title: 'Asset setup',
  description: 'Asset types, then maintenance types and preventive-maintenance schedules.',
  steps: [STEPS.assetTypes, STEPS.maintenance],
  review: { title: 'Review', description: 'Everything was saved as you went.', submitLabel: 'Finish asset setup' },
  commit: finish('Asset setup is complete.', '/admin/assets'),
};

export const checklistSetupWizard: WizardDefinition<InventorySetupContext> = {
  key: 'checklist-setup',
  title: 'Checklist setup',
  description: 'Build checklists, then schedule them per unit type.',
  steps: [STEPS.checklists, STEPS.schedules],
  review: { title: 'Review', description: 'Everything was saved as you went.', submitLabel: 'Finish checklist setup' },
  commit: finish('Checklist setup is complete.', '/admin/checklists'),
};

const DEFS = { 'inventory-setup': inventorySetupWizard, 'asset-setup': assetSetupWizard, 'checklist-setup': checklistSetupWizard } as const;

export function InventoryWizard({ which, context, saved, exitHref }: { which: keyof typeof DEFS; context: InventorySetupContext; saved: SavedProgress; exitHref: string }) {
  return <Wizard definition={DEFS[which]} context={context} saved={saved} exitHref={exitHref} />;
}
