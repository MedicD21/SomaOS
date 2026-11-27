'use client';
import { ActionForm } from '@/components/action-form';
import { Field, Input, Select } from '@/components/ui/field';
import { addBank, addLeaveLimit, addLeaveType, adjustBalance, decideExpiry, setBankArchived, setLimitArchived, setTypeArchived, setTypeAudience, setTypeUseLimit } from './actions';

type Opt = { id: string; label: string };

export function AddBankForm() {
  return (
    <ActionForm action={addBank} label="Add leave bank" submitLabel="Add bank" resetOnSuccess>
      {(e) => (
        <Field id="bank-label" label="Label" hint="A balance members draw from, such as Vacation or Sick leave." error={e.label}>
          <Input id="bank-label" name="label" required />
        </Field>
      )}
    </ActionForm>
  );
}

export function ArchiveBankForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return (
    <ActionForm action={setBankArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`}
      submitLabel={`${archived ? 'Restore' : 'Archive'} ${label}`} submitVariant="secondary" className="mt-2 space-y-2" />
  );
}

export function AddLimitForm({ units, shifts, types, today }: { units: Opt[]; shifts: Opt[]; types: Opt[]; today: string }) {
  return (
    <ActionForm action={addLeaveLimit} label="Add leave limit" submitLabel="Add limit" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ll-label" label="Label" error={e.label}><Input id="ll-label" name="label" required /></Field>
          <Field id="ll-max" label="Most members on leave at once" hint="0 means no one may be off." error={e.maxConcurrent}>
            <Input id="ll-max" name="maxConcurrent" type="number" min={0} max={1000} step={1} inputMode="numeric" required />
          </Field>
          <Field id="ll-unit" label="Station" hint="Includes sub-units. Blank means the whole department." error={e.orgUnitId}>
            <Select id="ll-unit" name="orgUnitId" defaultValue=""><option value="">— Whole department —</option>{units.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
          </Field>
          <Field id="ll-shift" label="Shift" error={e.shiftId}>
            <Select id="ll-shift" name="shiftId" defaultValue=""><option value="">— Any shift —</option>{shifts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
          </Field>
          <Field id="ll-type" label="Leave type" hint="Only this type counts toward, and is held to, the limit." error={e.leaveTypeId}>
            <Select id="ll-type" name="leaveTypeId" defaultValue=""><option value="">— Any leave type —</option>{types.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
          </Field>
          <Field id="ll-from" label="Starts" error={e.effectiveFrom}><Input id="ll-from" name="effectiveFrom" type="date" defaultValue={today} required /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function ArchiveLimitForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return (
    <ActionForm action={setLimitArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`}
      submitLabel={`${archived ? 'Restore' : 'Archive'} ${label}`} submitVariant="secondary" className="mt-2 space-y-2" />
  );
}

export function AddLeaveTypeForm({ banks }: { banks: Opt[] }) {
  return (
    <ActionForm action={addLeaveType} label="Add leave type" submitLabel="Add leave type" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="lt-label" label="Label" error={e.label}><Input id="lt-label" name="label" required /></Field>
          <Field id="lt-bank" label="Draws from" hint="Leave types without a balance (FMLA, bereavement) are only logged." error={e.bankId}>
            <Select id="lt-bank" name="bankId" defaultValue="">
              <option value="">— No balance —</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </Select>
          </Field>
          <Field id="lt-lead" label="Days of notice" hint="0 allows same-day and retroactive requests." error={e.leadTimeDays}>
            <Input id="lt-lead" name="leadTimeDays" type="number" min={0} max={365} defaultValue={0} />
          </Field>
          <Field id="lt-audience" label="Who can request it" hint={AUDIENCE_HINT} error={e.audience}>
            <AudienceSelect id="lt-audience" defaultValue="member" />
          </Field>
          <UseLimitFields prefix="lt" errors={e} />
          <div className="space-y-2 self-end">
            <label className="flex items-center gap-2"><input type="checkbox" name="requiresDocumentation" /> Documentation required</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="countsAsWorked" /> Counts as time worked</label>
          </div>
        </div>
      )}
    </ActionForm>
  );
}

const AUDIENCE_HINT = 'Officer-only types (admin, discipline, officer codes) are hidden from crew members.';

function AudienceSelect({ id, defaultValue }: { id: string; defaultValue: 'member' | 'officer' }) {
  return (
    <Select id={id} name="audience" defaultValue={defaultValue}>
      <option value="member">All members</option>
      <option value="officer">Officers and admin only</option>
    </Select>
  );
}

export function TypeAudienceForm({ id, label, audience }: { id: string; label: string; audience: 'member' | 'officer' }) {
  return (
    <ActionForm action={setTypeAudience.bind(null, id)} label={`Who can request ${label}`} submitLabel="Save" submitVariant="secondary" className="mt-2 space-y-2">
      {(e) => (
        <Field id={`aud-${id}`} label={`Who can request ${label}`} hint={AUDIENCE_HINT} error={e.audience}>
          <AudienceSelect id={`aud-${id}`} defaultValue={audience} />
        </Field>
      )}
    </ActionForm>
  );
}

export type UseLimit = { count: number | null; period: 'calendar_year' | 'rolling_12_months' | null; minHours: number | null };

const PERIOD_LABEL: Record<string, string> = { calendar_year: 'per calendar year', rolling_12_months: 'per 12 months (rolling)' };

/** "2 uses per calendar year, at least 2 h each", in words; null when there is no limit. */
export function describeUseLimit(l: UseLimit): string | null {
  const parts: string[] = [];
  if (l.count !== null && l.period) parts.push(`${l.count} ${l.count === 1 ? 'use' : 'uses'} ${PERIOD_LABEL[l.period]}`);
  if (l.minHours !== null) parts.push(`at least ${l.minHours} h each`);
  return parts.length ? parts.join(', ') : null;
}

function UseLimitFields({ prefix, errors, current }: { prefix: string; errors: Record<string, string | undefined>; current?: UseLimit }) {
  return (
    <>
      <Field id={`${prefix}-uses`} label="Most uses (optional)" hint="Pending and approved requests count; denied and cancelled do not. Blank means no limit." error={errors.useLimitCount}>
        <Input id={`${prefix}-uses`} name="useLimitCount" type="number" min={1} max={365} step={1} inputMode="numeric" defaultValue={current?.count ?? ''} />
      </Field>
      <Field id={`${prefix}-period`} label="Counted over" error={errors.useLimitPeriod}>
        <Select id={`${prefix}-period`} name="useLimitPeriod" defaultValue={current?.period ?? ''}>
          <option value="">— No use limit —</option>
          <option value="calendar_year">Each calendar year</option>
          <option value="rolling_12_months">Any 12 months (rolling)</option>
        </Select>
      </Field>
      <Field id={`${prefix}-min`} label="Minimum hours per use (optional)" hint="A request shorter than this is refused. Blank means no minimum." error={errors.minHoursPerUse}>
        <Input id={`${prefix}-min`} name="minHoursPerUse" type="number" min={0} max={168} step={0.25} inputMode="decimal" defaultValue={current?.minHours ?? ''} />
      </Field>
    </>
  );
}

export function TypeUseLimitForm({ id, label, limit }: { id: string; label: string; limit: UseLimit }) {
  return (
    <ActionForm action={setTypeUseLimit.bind(null, id)} label={`Use limit for ${label}`} submitLabel="Save use limit" submitVariant="secondary" className="mt-2 space-y-2">
      {(e) => <div className="grid gap-3 sm:grid-cols-3"><UseLimitFields prefix={`ul-${id}`} errors={e} current={limit} /></div>}
    </ActionForm>
  );
}

/** Expire, or keep with a reason, hours held because they reached the policy's age limit. */
export function ExpiryDecisionForms({ id, who }: { id: string; who: string }) {
  return (
    <div className="mt-2 grid gap-3 sm:grid-cols-2">
      <ActionForm action={decideExpiry.bind(null, id, true)} label={`Expire held hours for ${who}`} submitLabel="Expire the hours" submitVariant="secondary" />
      <ActionForm action={decideExpiry.bind(null, id, false)} label={`Keep held hours for ${who}`} submitLabel="Keep the hours">
        {(e) => (
          <Field id={`keep-${id}`} label="Why they are kept" hint="For example who approved it (at least 5 characters)." error={e.note}>
            <Input id={`keep-${id}`} name="note" required minLength={5} />
          </Field>
        )}
      </ActionForm>
    </div>
  );
}

export function ArchiveTypeForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return (
    <ActionForm action={setTypeArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`}
      submitLabel={`${archived ? 'Restore' : 'Archive'} ${label}`} submitVariant="secondary" className="mt-2 space-y-2" />
  );
}

export function AdjustForm({ members, banks }: { members: Opt[]; banks: Opt[] }) {
  return (
    <ActionForm action={adjustBalance} label="Adjust a balance" submitLabel="Adjust balance" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="adj-member" label="Member" error={e.memberId}>
            <Select id="adj-member" name="memberId" required>{members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
          </Field>
          <Field id="adj-bank" label="Bank" error={e.bankId}>
            <Select id="adj-bank" name="bankId" required>{banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select>
          </Field>
          <Field id="adj-hours" label="Hours" hint="Positive adds, negative removes." error={e.hours}>
            <Input id="adj-hours" name="hours" type="number" step="0.01" required />
          </Field>
          <Field id="adj-note" label="Note" hint="Why the balance is changing (at least 5 characters)." error={e.note}>
            <Input id="adj-note" name="note" required />
          </Field>
        </div>
      )}
    </ActionForm>
  );
}
