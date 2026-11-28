'use client';
import { useId, useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import {
  archiveChecklistSchedule, archiveKit, archiveMaintenanceSchedule, assignKit, closeSupplyRequest, createKit, inspectKit, recordCabinetCheck,
  recordMaintenance, saveCabinetType, saveChecklistSchedule, saveKitType, saveMaintenanceSchedule, saveMaintenanceType, setCabinetTypeArchived,
  setKitTypeArchived, setMaintenanceTypeArchived, setUnitTypeCabinets, verifyKit,
} from './depth-actions';
import { setPar } from './actions';

type Opt = { id: string; label: string };
type Line = { item: string; par: number };
const opts = (o: Opt[]) => o.map((x) => <option key={x.id} value={x.id}>{x.label}</option>);

/**
 * Edits a list of items with a PAR each; the list travels as JSON in a hidden `items` field.
 */
export function ContentsEditor({ items, initial, error }: { items: Opt[]; initial: Line[]; error?: string }) {
  const id = useId();
  const [lines, setLines] = useState<Line[]>(initial);
  const [pick, setPick] = useState('');
  const [par, setPar] = useState('1');
  const name = new Map(items.map((i) => [i.id, i.label]));
  const free = items.filter((i) => !lines.some((l) => l.item === i.id));
  const add = () => {
    const item = pick || free[0]?.id;
    const p = Number(par);
    if (!item || !(p > 0)) return;
    setLines([...lines, { item, par: p }]);
    setPick('');
    setPar('1');
  };
  return (
    <fieldset className="space-y-3">
      <legend className="font-semibold">Contents and PAR</legend>
      <input type="hidden" name="items" value={JSON.stringify(lines)} />
      {lines.length === 0 ? <p className="text-sm text-muted">No items yet.</p> : (
        <ul className="space-y-2" aria-label="Contents">
          {lines.map((l, n) => (
            <li key={l.item} className="flex flex-wrap items-end gap-2 rounded-md border border-line p-2">
              <span className="min-w-40 flex-1 font-medium">{name.get(l.item) ?? 'Archived item'}</span>
              <label className="text-sm" htmlFor={`${id}-par-${n}`}>PAR</label>
              <input id={`${id}-par-${n}`} type="number" min="0" step="any" inputMode="decimal" value={l.par}
                className="min-h-11 w-24 rounded-md border border-line bg-surface px-2"
                onChange={(e) => setLines(lines.map((x, i) => (i === n ? { ...x, par: Number(e.target.value) } : x)))} />
              <Button type="button" variant="secondary" onClick={() => setLines(lines.filter((_, i) => i !== n))}>Remove {name.get(l.item) ?? 'item'}</Button>
            </li>
          ))}
        </ul>
      )}
      {free.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <label htmlFor={`${id}-pick`} className="block text-sm font-medium">Item to add</label>
            <select id={`${id}-pick`} value={pick} onChange={(e) => setPick(e.target.value)} className="block min-h-11 w-full rounded-md border border-line bg-surface px-3">
              {free.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-newpar`} className="block text-sm font-medium">PAR</label>
            <input id={`${id}-newpar`} type="number" min="0" step="any" inputMode="decimal" value={par} onChange={(e) => setPar(e.target.value)}
              className="min-h-11 w-24 rounded-md border border-line bg-surface px-2" />
          </div>
          <Button type="button" variant="secondary" onClick={add}>Add item</Button>
        </div>
      )}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </fieldset>
  );
}

export function CabinetTypeForm({ items, initial }: { items: Opt[]; initial?: { id: string; label: string; lines: Line[] } }) {
  const p = initial?.id ?? 'new';
  return (
    <ActionForm action={saveCabinetType} label={initial ? `Edit ${initial.label}` : 'Add a cabinet type'} submitLabel={initial ? 'Save cabinet' : 'Add cabinet'} resetOnSuccess={!initial}>
      {(e) => (
        <div className="space-y-3">
          {initial && <input type="hidden" name="id" value={initial.id} />}
          <Field id={`cab-label-${p}`} label="Cabinet name" hint="For example Cabinet A, Drug drawer, Outside compartment 1." error={e.label}>
            <Input id={`cab-label-${p}`} name="label" defaultValue={initial?.label} required />
          </Field>
          <ContentsEditor key={JSON.stringify(initial?.lines ?? [])} items={items} initial={initial?.lines ?? []} error={e.items} />
        </div>
      )}
    </ActionForm>
  );
}

export function ArchiveCabinetTypeForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return <ActionForm action={setCabinetTypeArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`} submitLabel={archived ? 'Restore' : 'Archive'} submitVariant="secondary" className="" />;
}

export function UnitTypeCabinetsForm({ unitType, cabinets }: { unitType: { id: string; label: string; cabinetIds: string[] }; cabinets: Opt[] }) {
  return (
    <ActionForm action={setUnitTypeCabinets} label={`Cabinets on ${unitType.label}`} submitLabel={`Save ${unitType.label} cabinets`}>
      <input type="hidden" name="assetTypeId" value={unitType.id} />
      <fieldset className="space-y-1">
        <legend className="font-semibold">{unitType.label}</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {cabinets.map((c) => (
            <label key={c.id} className="inline-flex min-h-11 items-center gap-2">
              <input type="checkbox" name="cabinetIds" value={c.id} defaultChecked={unitType.cabinetIds.includes(c.id)} className="h-5 w-5" />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>
    </ActionForm>
  );
}

export function KitTypeForm({ items, initial }: { items: Opt[]; initial?: { id: string; label: string; trackId: boolean; requireSeal: boolean; inspect: boolean; lines: Line[] } }) {
  const p = initial?.id ?? 'new';
  return (
    <ActionForm action={saveKitType} label={initial ? `Edit ${initial.label}` : 'Add a kit type'} submitLabel={initial ? 'Save kit type' : 'Add kit type'} resetOnSuccess={!initial}>
      {(e) => (
        <div className="space-y-3">
          {initial && <input type="hidden" name="id" value={initial.id} />}
          <Field id={`kt-label-${p}`} label="Kit type name" hint="For example Airway bag, IV roll, Monitor." error={e.label}>
            <Input id={`kt-label-${p}`} name="label" defaultValue={initial?.label} required />
          </Field>
          <div className="flex flex-wrap gap-4">
            <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" name="trackId" className="h-5 w-5" defaultChecked={initial?.trackId ?? false} /> Track each kit by ID</label>
            <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" name="requireSeal" className="h-5 w-5" defaultChecked={initial?.requireSeal ?? false} /> Sealed (record seal numbers)</label>
            <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" name="inspect" className="h-5 w-5" defaultChecked={initial?.inspect ?? true} /> Inspect contents (not just verify it is there)</label>
          </div>
          <ContentsEditor key={JSON.stringify(initial?.lines ?? [])} items={items} initial={initial?.lines ?? []} error={e.items} />
        </div>
      )}
    </ActionForm>
  );
}

export function ArchiveKitTypeForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return <ActionForm action={setKitTypeArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`} submitLabel={archived ? 'Restore' : 'Archive'} submitVariant="secondary" className="" />;
}

export function AddKitForm({ kitTypes, units, members }: { kitTypes: (Opt & { trackId: boolean; requireSeal: boolean })[]; units: Opt[]; members: Opt[] }) {
  return (
    <ActionForm action={createKit} label="Add a kit" submitLabel="Add kit" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="kit-type" label="Kit type" error={e.kitTypeId}><Select id="kit-type" name="kitTypeId" required>{opts(kitTypes)}</Select></Field>
          <Field id="kit-ident" label="Kit ID (if tracked)" hint="Required for kit types tracked by ID." error={e.identifier}><Input id="kit-ident" name="identifier" /></Field>
          <Field id="kit-unit" label="On unit" error={e.assetId}><Select id="kit-unit" name="assetId" defaultValue=""><option value="">— Not on a unit —</option>{opts(units)}</Select></Field>
          <Field id="kit-member" label="Or checked out to" error={e.memberId}><Select id="kit-member" name="memberId" defaultValue=""><option value="">— Nobody —</option>{opts(members)}</Select></Field>
          <Field id="kit-seal" label="Seal number (if sealed)" error={e.seal}><Input id="kit-seal" name="seal" /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function AssignKitForm({ kitId, label, units, members }: { kitId: string; label: string; units: Opt[]; members: Opt[] }) {
  const p = kitId.slice(0, 8);
  return (
    <ActionForm action={assignKit.bind(null, kitId)} label={`Move ${label}`} submitLabel="Move kit" submitVariant="secondary">
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id={`mv-unit-${p}`} label="To unit" error={e.assetId}><Select id={`mv-unit-${p}`} name="assetId" defaultValue=""><option value="">— None —</option>{opts(units)}</Select></Field>
          <Field id={`mv-member-${p}`} label="Or to person" error={e.memberId}><Select id={`mv-member-${p}`} name="memberId" defaultValue=""><option value="">— None (back to stock) —</option>{opts(members)}</Select></Field>
          <Field id={`mv-note-${p}`} label="Note (optional)" error={e.note}><Input id={`mv-note-${p}`} name="note" /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function ArchiveKitForm({ kitId, label }: { kitId: string; label: string }) {
  const p = kitId.slice(0, 8);
  return (
    <ActionForm action={archiveKit.bind(null, kitId)} label={`Archive ${label}`} submitLabel="Archive kit" submitVariant="danger">
      {(e) => <Field id={`ak-reason-${p}`} label="Reason" error={e.reason}><Input id={`ak-reason-${p}`} name="reason" required /></Field>}
    </ActionForm>
  );
}

export function VerifyKitForm({ kitId, label, requireSeal }: { kitId: string; label: string; requireSeal: boolean }) {
  const p = kitId.slice(0, 8);
  return (
    <ActionForm action={verifyKit.bind(null, kitId)} label={`Verify ${label}`} submitLabel={`Verify ${label}`} submitVariant="secondary">
      {(e) => (requireSeal ? (
        <Field id={`vk-seal-${p}`} label="Seal number you see" error={e.seal}><Input id={`vk-seal-${p}`} name="seal" required /></Field>
      ) : null)}
    </ActionForm>
  );
}

type CountItem = { itemId: string; itemName: string; unit: string; par: number };

function CountLines({ prefix, lines, errors }: { prefix: string; lines: CountItem[]; errors: Record<string, string> }) {
  return (
    <ul className="space-y-2" aria-label="Items to count">
      {lines.map((l) => {
        const base = `${prefix}-${l.itemId.slice(0, 8)}`;
        return (
          <li key={l.itemId} className="grid gap-2 rounded-md border border-line p-2 sm:grid-cols-4">
            <span className="font-medium sm:col-span-4">{l.itemName} <span className="text-sm text-muted">· PAR {l.par} {l.unit}</span></span>
            <Field id={`${base}-oh`} label={`On hand: ${l.itemName}`} error={errors[`onHand.${l.itemId}`]}>
              <Input id={`${base}-oh`} name={`onHand.${l.itemId}`} type="number" min="0" step="any" inputMode="decimal" required />
            </Field>
            <Field id={`${base}-exp`} label="Expires (optional)" error={errors[`expires.${l.itemId}`]}>
              <Input id={`${base}-exp`} name={`expires.${l.itemId}`} type="date" />
            </Field>
            <Field id={`${base}-lot`} label="Lot (optional)" error={errors[`lot.${l.itemId}`]}>
              <Input id={`${base}-lot`} name={`lot.${l.itemId}`} maxLength={80} />
            </Field>
          </li>
        );
      })}
    </ul>
  );
}

export function CabinetCheckForm({ assetId, cabinet }: { assetId: string; cabinet: { id: string; label: string; items: CountItem[] } }) {
  const ids = cabinet.items.map((i) => i.itemId);
  const p = `cc-${cabinet.id.slice(0, 8)}`;
  return (
    <ActionForm action={recordCabinetCheck.bind(null, assetId, cabinet.id, ids)} label={`Check ${cabinet.label}`} submitLabel={`Submit ${cabinet.label}`} resetOnSuccess>
      {(e) => (
        <div className="space-y-3">
          <CountLines prefix={p} lines={cabinet.items} errors={e} />
          <Field id={`${p}-note`} label="Note (optional)" error={e.note}><Input id={`${p}-note`} name="note" maxLength={500} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function InspectKitForm({ kit }: { kit: { id: string; label: string; requireSeal: boolean; items: CountItem[] } }) {
  const ids = kit.items.map((i) => i.itemId);
  const p = `ik-${kit.id.slice(0, 8)}`;
  return (
    <ActionForm action={inspectKit.bind(null, kit.id, ids)} label={`Inspect ${kit.label}`} submitLabel={`Submit inspection of ${kit.label}`} resetOnSuccess>
      {(e) => (
        <div className="space-y-3">
          <CountLines prefix={p} lines={kit.items} errors={e} />
          {kit.requireSeal && <Field id={`${p}-seal`} label="New seal number" error={e.seal}><Input id={`${p}-seal`} name="seal" required /></Field>}
          <Field id={`${p}-note`} label="Note (optional)" error={e.note}><Input id={`${p}-note`} name="note" maxLength={500} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function CloseSupplyRequestForm({ id }: { id: string }) {
  const p = id.slice(0, 8);
  return (
    <ActionForm action={closeSupplyRequest.bind(null, id)} label="Close supply request" submitLabel="Save" submitVariant="secondary">
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`sr-status-${p}`} label="Outcome" error={e.status}>
            <Select id={`sr-status-${p}`} name="status" defaultValue="filled"><option value="filled">Filled</option><option value="cancelled">Cancelled</option></Select>
          </Field>
          <Field id={`sr-note-${p}`} label="Note (needed to cancel)" error={e.note}><Input id={`sr-note-${p}`} name="note" /></Field>
        </div>
      )}
    </ActionForm>
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATUSES = [['in_service', 'In service'], ['reserve', 'Reserve'], ['out_of_service', 'Out of service'], ['maintenance', 'Maintenance']] as const;

export function ChecklistScheduleForm({ templates, unitTypes }: { templates: { key: string; label: string }[]; unitTypes: Opt[] }) {
  const [freq, setFreq] = useState('daily');
  return (
    <ActionForm action={saveChecklistSchedule} label="Schedule a checklist" submitLabel="Save schedule">
      {(e) => (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="cs-tpl" label="Checklist" error={e.templateKey}><Select id="cs-tpl" name="templateKey" required>{templates.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
            <Field id="cs-type" label="Unit type" error={e.assetTypeId}><Select id="cs-type" name="assetTypeId" required>{opts(unitTypes)}</Select></Field>
            <Field id="cs-freq" label="How often" error={e.frequency}>
              <Select id="cs-freq" name="frequency" value={freq} onChange={(ev) => setFreq(ev.target.value)}>
                <option value="daily">Every day</option><option value="weekly">Once a week</option><option value="on_demand">On demand (not scheduled)</option>
              </Select>
            </Field>
            {freq === 'weekly' && (
              <Field id="cs-day" label="On" error={e.weekday}><Select id="cs-day" name="weekday" defaultValue="1">{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select></Field>
            )}
          </div>
          <fieldset>
            <legend className="text-sm font-medium">Only for units that are</legend>
            <div className="flex flex-wrap gap-4">
              {STATUSES.map(([v, l]) => (
                <label key={v} className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" name="statuses" value={v} defaultChecked={v === 'in_service'} className="h-5 w-5" /> {l}</label>
              ))}
            </div>
          </fieldset>
        </div>
      )}
    </ActionForm>
  );
}

export function RemoveScheduleForm({ id, label, kind }: { id: string; label: string; kind: 'checklist' | 'maintenance' }) {
  const action = kind === 'checklist' ? archiveChecklistSchedule.bind(null, id) : archiveMaintenanceSchedule.bind(null, id);
  return <ActionForm action={action} label={`Remove schedule ${label}`} submitLabel="Remove" submitVariant="secondary" className="" />;
}

export function MaintenanceTypeForm() {
  return (
    <ActionForm action={saveMaintenanceType} label="Add a maintenance type" submitLabel="Add maintenance type" resetOnSuccess>
      {(e) => <Field id="mt-label" label="Name" hint="For example Preventive maintenance, Battery replacement, Cleaning." error={e.label}><Input id="mt-label" name="label" required /></Field>}
    </ActionForm>
  );
}

export function ArchiveMaintenanceTypeForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return <ActionForm action={setMaintenanceTypeArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`} submitLabel={archived ? 'Restore' : 'Archive'} submitVariant="secondary" className="" />;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function MaintenanceScheduleForm({ assetTypes, maintenanceTypes }: { assetTypes: Opt[]; maintenanceTypes: Opt[] }) {
  const [kind, setKind] = useState('interval');
  return (
    <ActionForm action={saveMaintenanceSchedule} label="Schedule maintenance" submitLabel="Save schedule">
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ms-type" label="Asset type" error={e.assetTypeId}><Select id="ms-type" name="assetTypeId" required>{opts(assetTypes)}</Select></Field>
          <Field id="ms-mt" label="Maintenance" error={e.maintenanceTypeId}><Select id="ms-mt" name="maintenanceTypeId" required>{opts(maintenanceTypes)}</Select></Field>
          <Field id="ms-kind" label="Repeats" error={e.kind}>
            <Select id="ms-kind" name="kind" value={kind} onChange={(ev) => setKind(ev.target.value)}>
              <option value="interval">Every so many days after it was last done</option><option value="annual">Every year on a date</option>
            </Select>
          </Field>
          {kind === 'interval' ? (
            <Field id="ms-days" label="Every how many days" error={e.intervalDays}><Input id="ms-days" name="intervalDays" type="number" min="1" max="3660" inputMode="numeric" required /></Field>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Field id="ms-month" label="Month" error={e.month}><Select id="ms-month" name="month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
              <Field id="ms-day" label="Day" error={e.day}><Input id="ms-day" name="day" type="number" min="1" max="31" inputMode="numeric" required /></Field>
            </div>
          )}
        </div>
      )}
    </ActionForm>
  );
}

export function RecordMaintenanceForm({ assetId, maintenanceTypes, today }: { assetId: string; maintenanceTypes: Opt[]; today: string }) {
  return (
    <ActionForm action={recordMaintenance.bind(null, assetId)} label="Record maintenance" submitLabel="Record maintenance" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="rm-type" label="What was done" error={e.maintenanceTypeId}><Select id="rm-type" name="maintenanceTypeId" required>{opts(maintenanceTypes)}</Select></Field>
          <Field id="rm-date" label="Date done" error={e.performedOn}><Input id="rm-date" name="performedOn" type="date" defaultValue={today} max={today} required /></Field>
          <Field id="rm-note" label="Note (optional)" error={e.note}><Input id="rm-note" name="note" maxLength={500} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

/** Supply-room min/max: min is when to reorder, max is what to order up to (stored as the par level). */
export function ReorderLevelForm({ locations, items }: { locations: Opt[]; items: Opt[] }) {
  return (
    <ActionForm action={setPar} label="Set a reorder level" submitLabel="Save reorder level" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ro-loc" label="Supply room or location" error={e.locationId}><Select id="ro-loc" name="locationId" required>{opts(locations)}</Select></Field>
          <Field id="ro-item" label="Item" error={e.itemId}><Select id="ro-item" name="itemId" required>{opts(items)}</Select></Field>
          <Field id="ro-min" label="Min (reorder at or below)" error={e.min}><Input id="ro-min" name="min" type="number" min="0" step="any" inputMode="decimal" required /></Field>
          <Field id="ro-max" label="Max (order up to)" error={e.par}><Input id="ro-max" name="par" type="number" min="0" step="any" inputMode="decimal" required /></Field>
        </div>
      )}
    </ActionForm>
  );
}
