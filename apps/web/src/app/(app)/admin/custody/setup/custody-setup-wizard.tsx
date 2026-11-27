'use client';
import Link from 'next/link';
import {
  CS_LOCATION_KINDS,
  CUSTODY_COUNT_FREQUENCIES,
  CUSTODY_COUNT_FREQUENCY_LABEL,
  custodyCountsStepSchema,
  custodySealsStepSchema,
  custodyWitnessStepSchema,
  type CustodyPolicy,
} from '@soma/validators';
import { Wizard, WizardCheckbox, WizardCheckboxGroup, WizardSelect, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import { saveCustodyPolicyFromWizard } from '../actions';
import { AddItemForm, AddLocationForm, AddLotForm } from '../forms';

type Opt = { id: string; label: string };

/** Loaded by page.tsx on every render, so lists update after each embedded save. */
export type CustodySetupContext = {
  locations: { id: string; name: string; kind: string; unit: string }[];
  items: { id: string; label: string; lots: string[] }[];
  units: Opt[];
  members: Opt[];
  policy: CustodyPolicy;
};
type P = StepProps<CustodySetupContext>;

const KIND_LABEL: Record<string, string> = { vault: 'Vault', station: 'Station safe', unit: 'Unit (apparatus)', drug_box: 'Drug box', member: 'Carried by a member' };

function List({ items, empty, label }: { items: string[]; empty: string; label: string }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul aria-label={label} className="space-y-1">
      {items.map((i, n) => <li key={n} className="rounded-md border border-line px-3 py-2 text-sm">{i}</li>)}
    </ul>
  );
}

function Locations(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <List label="Custody locations" items={c.locations.map((l) => `${l.name} (${KIND_LABEL[l.kind] ?? l.kind}, ${l.unit})`)} empty="No custody locations yet." />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a custody location</h3>
        <AddLocationForm units={c.units} members={c.members} />
      </div>
      <p className="text-sm text-muted">Archive a location later on the <Link className="underline" href="/admin/custody">Custody</Link> page once it holds nothing.</p>
    </div>
  );
}

function Catalogue(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <List label="Medications" items={c.items.map((i) => `${i.label}${i.lots.length ? `: lots ${i.lots.join(', ')}` : ': no lots yet'}`)} empty="No medications yet." />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-md border border-line p-4">
          <h3 className="mb-3 font-semibold">Add a medication</h3>
          <AddItemForm />
        </div>
        {c.items.length > 0 && (
          <div className="rounded-md border border-line p-4">
            <h3 className="mb-3 font-semibold">Add a lot</h3>
            <AddLotForm items={c.items.map((i) => ({ id: i.id, label: i.label }))} />
          </div>
        )}
      </div>
    </div>
  );
}

function Counts(p: P) {
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="frequency" label="How often stock is counted" options={CUSTODY_COUNT_FREQUENCIES.map((f) => ({ value: f, label: CUSTODY_COUNT_FREQUENCY_LABEL[f] }))} />
      <WizardCheckboxGroup step={p} name="locationKinds" label="Locations that are counted" options={CS_LOCATION_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] ?? k }))} />
      <p className="text-sm text-muted">Every count is blind and needs a second member as witness; that rule is always on.</p>
    </div>
  );
}

function Witness(p: P) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Waste, adjustments, counts and seal breaks always need a witness from another member. Choose any extra situations your policy requires.</p>
      <WizardCheckbox step={p} name="administer" label="Giving a dose to a patient needs a witness (policy)" />
      <WizardCheckbox step={p} name="transferToMember" label="Handing medication to a member needs a witness (policy)" />
    </div>
  );
}

function Seals(p: P) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="drugBoxesSealed" label="Drug boxes are kept sealed with numbered seals" />
      <WizardCheckbox step={p} name="checkSealOnCount" label="The seal number is checked at every count" />
      <p className="text-sm text-muted">A seal number can only be used once, and breaking a seal always needs a reason and a witness.</p>
    </div>
  );
}

const yes = (v: unknown) => (v === true ? 'Yes' : 'No');

export const custodySetupWizard: WizardDefinition<CustodySetupContext> = {
  key: 'custody-setup',
  title: 'Controlled-substance setup',
  description: 'Locations, medications, count schedule, witness and seal rules. Progress is saved after every step.',
  steps: [
    {
      key: 'locations',
      title: 'Custody locations',
      description: 'Where controlled medications are kept: vaults, station safes, units and drug boxes.',
      form: false,
      Component: Locations,
      summary: (_v, _d, c) => [{ label: 'Locations', value: c.locations.length ? c.locations.map((l) => l.name).join(', ') : 'None yet' }],
    },
    {
      key: 'catalogue',
      title: 'Drug catalogue',
      description: 'The medications you track, with their lots and expiry dates.',
      form: false,
      Component: Catalogue,
      summary: (_v, _d, c) => [{ label: 'Medications', value: c.items.length ? c.items.map((i) => i.label).join(', ') : 'None yet' }],
    },
    {
      key: 'counts',
      title: 'Count schedule',
      description: 'How often stock is counted, and where.',
      schema: custodyCountsStepSchema,
      defaults: (c) => ({ ...c.policy.counts }),
      Component: Counts,
      summary: (v) => [
        { label: 'Counted', value: CUSTODY_COUNT_FREQUENCY_LABEL[v.frequency as keyof typeof CUSTODY_COUNT_FREQUENCY_LABEL] ?? String(v.frequency) },
        { label: 'Where', value: ((v.locationKinds as string[] | undefined) ?? []).map((k) => KIND_LABEL[k] ?? k).join(', ') || 'Nowhere chosen' },
      ],
    },
    {
      key: 'witness',
      title: 'Witness rules',
      description: 'When a second member must confirm.',
      schema: custodyWitnessStepSchema,
      defaults: (c) => ({ ...c.policy.witness }),
      Component: Witness,
      summary: (v) => [
        { label: 'Witness for giving a dose', value: yes(v.administer) },
        { label: 'Witness for handing to a member', value: yes(v.transferToMember) },
      ],
    },
    {
      key: 'seals',
      title: 'Seal rules',
      description: 'How drug boxes are sealed and checked.',
      schema: custodySealsStepSchema,
      defaults: (c) => ({ ...c.policy.seals }),
      Component: Seals,
      summary: (v) => [
        { label: 'Drug boxes sealed', value: yes(v.drugBoxesSealed) },
        { label: 'Seal checked at counts', value: yes(v.checkSealOnCount) },
      ],
    },
  ],
  review: {
    title: 'Review and save',
    description: 'Locations and medications are already saved. Saving now records your count, witness and seal rules; they are shown to members as the department’s policy and do not change how custody records are kept.',
    submitLabel: 'Save custody rules',
  },
  commit: (data) => saveCustodyPolicyFromWizard({ counts: data.counts, witness: data.witness, seals: data.seals }),
};

export function CustodySetupWizard({ context, saved }: { context: CustodySetupContext; saved: SavedProgress }) {
  return <Wizard definition={custodySetupWizard} context={context} saved={saved} exitHref="/admin/custody" />;
}
