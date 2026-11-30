'use client';
import Link from 'next/link';
import { credentialExpiry, type Validity } from '@soma/schedule-engine';
import {
  memberCredentialsStepSchema,
  memberIdentityStepSchema,
  memberInviteStepSchema,
  memberPlacementStepSchema,
  memberRolesStepSchema,
} from '@soma/validators';
import { z } from 'zod';
import { FileUpload } from '@/components/file-upload';
import { Button } from '@/components/ui/button';
import { Wizard, WizardCheckbox, WizardCheckboxGroup, WizardSelect, WizardText, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import { addMemberFromWizard } from '../actions';

type Opt = { value: string; label: string };

/** Loaded by page.tsx (server) and passed in; everything here is serialisable. */
export type AddMemberContext = {
  ranks: Opt[];
  units: Opt[];
  shifts: Opt[];
  roles: (Opt & { key: string; hint: string })[];
  credentialTypes: (Opt & { validity: Validity })[];
  customFields: { key: string; label: string; type: string; required: boolean; options?: { value: string; label: string }[] }[];
  can: { roles: boolean; credentials: boolean; upload: boolean };
  terms: { member: string; station: string; shift: string };
  today: string;
};
type P = StepProps<AddMemberContext>;

const EMPLOYMENT: Opt[] = [
  { value: 'career_full_time', label: 'Career full-time' },
  { value: 'career_part_time', label: 'Career part-time' },
  { value: 'volunteer', label: 'Volunteer' },
  { value: 'per_diem', label: 'Per diem' },
  { value: 'other', label: 'Other' },
];

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const labelOf = (opts: Opt[], v: unknown) => opts.find((o) => o.value === v)?.label ?? '—';

// Steps -------------------------------------------------------------------------------------

function Identity(p: P) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <WizardText step={p} name="firstName" label="First name" required autoComplete="off" />
      <WizardText step={p} name="lastName" label="Last name" required autoComplete="off" />
      <WizardText step={p} name="preferredName" label="Preferred name" hint="Shown on the roster instead of the first name." />
      <WizardText step={p} name="employeeNumber" label="Employee number" />
      <WizardText step={p} name="email" type="email" label="Email" hint="Needed to send a sign-in invitation." />
      <WizardText step={p} name="phone" type="tel" label="Phone" />
      <WizardSelect step={p} name="employmentType" label="Employment type" options={EMPLOYMENT} />
      <WizardText step={p} name="hireDate" type="date" label="Hire date" hint="Used for seniority and leave accrual." />
      <WizardText step={p} name="seniorityDate" type="date" label="Seniority date" hint="Leave blank when it is the hire date." />
    </div>
  );
}

function Placement(p: P) {
  const { context: c } = p;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <WizardSelect step={p} name="rankId" label="Rank" options={c.ranks} placeholder="— No rank —" />
      <WizardSelect step={p} name="orgUnitId" label={c.terms.station} options={c.units} placeholder="— Not assigned yet —"
        hint="Their primary station or unit. Officers' approvals and leave limits follow it." />
      <WizardSelect step={p} name="shiftId" label={c.terms.shift} options={c.shifts} placeholder="— No shift —"
        hint="The platoon they work on." />
      <WizardText step={p} name="effectiveFrom" type="date" label="Assignment starts" hint="Usually the hire date." />
    </div>
  );
}

function Roles(p: P) {
  const { context: c } = p;
  const station = s(p.data.placement?.orgUnitId);
  return (
    <div className="space-y-4">
      <WizardCheckboxGroup step={p} name="roleIds" label="Roles" options={c.roles.map((r) => ({ value: r.value, label: r.label, hint: r.hint }))}
        hint="Most members need only the basic member role. Only roles you can grant are listed; officer roles can be added later under Grants." />
      <WizardSelect step={p} name="scope" label="Where these roles apply" options={[
        { value: 'department', label: 'Whole department' },
        ...(station ? [{ value: 'station', label: `Only ${labelOf(c.units, station)} and below` }] : []),
      ]} />
    </div>
  );
}

type CredRow = { typeId: string; number: string; issuedOn: string };

function Credentials(p: P) {
  const { context: c } = p;
  const rows = (Array.isArray(p.values.credentials) ? p.values.credentials : []) as CredRow[];
  const update = (i: number, patch: Partial<CredRow>) => p.set('credentials', rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const add = () => p.set('credentials', [...rows, { typeId: c.credentialTypes[0]?.value ?? '', number: '', issuedOn: '' }]);
  const remove = (i: number) => p.set('credentials', rows.filter((_, n) => n !== i));
  const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg';
  return (
    <div className="space-y-4">
      {rows.length === 0 && <p className="text-muted">No credentials added. You can add them now or later on the member&apos;s page.</p>}
      {rows.map((r, i) => {
        const type = c.credentialTypes.find((t) => t.value === r.typeId);
        const expires = type && /^\d{4}-\d{2}-\d{2}$/.test(r.issuedOn) ? credentialExpiry(type.validity, r.issuedOn) : undefined;
        const id = `${p.idPrefix}-${i}`;
        const err = (f: string) => p.errors[`credentials.${i}.${f}`];
        return (
          <fieldset key={i} className="space-y-3 rounded-md border border-line p-4">
            <legend className="px-1 font-medium">Credential {i + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor={`${id}-type`} className="block text-sm font-medium">Type</label>
                <select id={`${id}-type`} className={control} value={r.typeId} onChange={(e) => update(i, { typeId: e.target.value })}
                  aria-invalid={err('typeId') ? true : undefined} aria-describedby={err('typeId') ? `${id}-type-error` : undefined}>
                  <option value="">— Choose —</option>
                  {c.credentialTypes.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                {err('typeId') && <p id={`${id}-type-error`} className="text-sm text-danger">{err('typeId')}</p>}
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-number`} className="block text-sm font-medium">Number (optional)</label>
                <input id={`${id}-number`} className={control} value={r.number} maxLength={60} onChange={(e) => update(i, { number: e.target.value })} />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-issued`} className="block text-sm font-medium">Issued on</label>
                <input id={`${id}-issued`} type="date" className={control} value={r.issuedOn} onChange={(e) => update(i, { issuedOn: e.target.value })}
                  aria-invalid={err('issuedOn') ? true : undefined} aria-describedby={err('issuedOn') ? `${id}-issued-error` : undefined} />
                {err('issuedOn') && <p id={`${id}-issued-error`} className="text-sm text-danger">{err('issuedOn')}</p>}
              </div>
            </div>
            <p className="text-sm text-muted" aria-live="polite">
              {expires === undefined ? 'The expiry date is calculated from the type and issue date.' : `Expires ${expires ?? 'never'}.`}
            </p>
            <Button type="button" variant="secondary" onClick={() => remove(i)}>Remove credential {i + 1}</Button>
          </fieldset>
        );
      })}
      <Button type="button" variant="secondary" onClick={add} disabled={rows.length >= 30}>Add a credential</Button>
      <p className="text-sm text-muted">You can attach a copy of each certificate on the last screen, after the member is saved.</p>
    </div>
  );
}

function CustomFields(p: P) {
  const { context: c } = p;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {c.customFields.map((d) => {
        if (d.type === 'boolean') return <WizardCheckbox key={d.key} step={p} name={d.key} label={d.label} />;
        if (d.type === 'select') return <WizardSelect key={d.key} step={p} name={d.key} label={d.label} options={d.options ?? []} placeholder={d.required ? '— Choose —' : '—'} required={d.required} />;
        if (d.type === 'multi_select') return <WizardCheckboxGroup key={d.key} step={p} name={d.key} label={d.label} options={d.options ?? []} />;
        const type = d.type === 'date' ? 'date' : d.type === 'number' || d.type === 'integer' ? 'number' : d.type === 'email' ? 'email' : d.type === 'phone' ? 'tel' : 'text';
        return <WizardText key={d.key} step={p} name={d.key} label={d.label} type={type} required={d.required} />;
      })}
    </div>
  );
}

function Invite(p: P) {
  const email = s(p.data.identity?.email);
  return email ? (
    <WizardCheckbox step={p} name="sendInvite" label={`Email a sign-in invitation to ${email}`}
      hint="They choose a password and accept the invitation. You can also send it later from their page." />
  ) : (
    <p className="text-muted">No email address was entered, so no invitation can be sent. You can add an email and invite them later.</p>
  );
}

/** Required department fields must be filled in; the server checks types and options. */
const customSchema = (c: AddMemberContext) =>
  z.object(Object.fromEntries(c.customFields.filter((d) => d.required && d.type !== 'boolean').map((d) => [
    d.key,
    z.unknown().refine((v) => (Array.isArray(v) ? v.length > 0 : s(v).trim() !== ''), 'Required'),
  ])));

// Definition --------------------------------------------------------------------------------

export const addMemberWizard: WizardDefinition<AddMemberContext> = {
  key: 'add-member',
  title: 'Add a member',
  description: 'A few short steps. Your answers are saved as you go, so you can stop and come back.',
  steps: [
    {
      key: 'identity',
      title: 'Who they are',
      description: 'Name, contact details and employment.',
      help: 'Only the first and last name are required. An email address lets them sign in to SomaOS.',
      schema: memberIdentityStepSchema,
      defaults: () => ({ employmentType: 'career_full_time' }),
      Component: Identity,
      summary: (v) => [
        { label: 'Name', value: `${s(v.firstName)} ${s(v.lastName)}${v.preferredName ? ` ("${s(v.preferredName)}")` : ''}` },
        { label: 'Employee number', value: s(v.employeeNumber) || '—' },
        { label: 'Email', value: s(v.email) || '—' },
        { label: 'Phone', value: s(v.phone) || '—' },
        { label: 'Employment', value: labelOf(EMPLOYMENT, v.employmentType) },
        { label: 'Hire date', value: s(v.hireDate) || '—' },
      ],
    },
    {
      key: 'placement',
      title: 'Rank and assignment',
      description: 'Their rank, home station and shift.',
      help: 'Leave the station blank if they are not assigned yet. A regular seat can be set on their page afterwards.',
      schema: memberPlacementStepSchema,
      defaults: (c) => ({ rankId: '', orgUnitId: '', shiftId: '', effectiveFrom: c.today }),
      Component: Placement,
      summary: (v, _d, c) => [
        { label: 'Rank', value: labelOf(c.ranks, v.rankId) },
        { label: c.terms.station, value: labelOf(c.units, v.orgUnitId) },
        { label: c.terms.shift, value: labelOf(c.shifts, v.shiftId) },
        ...(v.orgUnitId ? [{ label: 'Assignment starts', value: s(v.effectiveFrom) }] : []),
      ],
    },
    {
      key: 'roles',
      title: 'Roles',
      description: 'What they may do in SomaOS.',
      schema: memberRolesStepSchema,
      defaults: (c) => ({ roleIds: c.roles.filter((r) => r.key === 'member').map((r) => r.value), scope: 'department' }),
      skipIf: (_d, c) => !c.can.roles || c.roles.length === 0,
      Component: Roles,
      summary: (v, _d, c) => {
        const ids = (v.roleIds as string[] | undefined) ?? [];
        return [
          { label: 'Roles', value: ids.length ? ids.map((id) => labelOf(c.roles, id)).join(', ') : 'None' },
          { label: 'Applies to', value: v.scope === 'station' ? 'Their station and below' : 'Whole department' },
        ];
      },
    },
    {
      key: 'credentials',
      title: 'Credentials',
      description: 'Certifications they already hold.',
      help: 'Expiry dates are calculated from each credential type, the same way as on the member page.',
      schema: memberCredentialsStepSchema,
      defaults: () => ({ credentials: [] }),
      skipIf: (_d, c) => !c.can.credentials || c.credentialTypes.length === 0,
      Component: Credentials,
      summary: (v, _d, c) => ((v.credentials as CredRow[] | undefined) ?? []).map((r) => {
        const type = c.credentialTypes.find((t) => t.value === r.typeId);
        const exp = type && r.issuedOn ? credentialExpiry(type.validity, r.issuedOn) : null;
        return { label: type?.label ?? 'Credential', value: `issued ${r.issuedOn}${r.number ? `, no. ${r.number}` : ''}, expires ${exp ?? 'never'}` };
      }),
    },
    {
      key: 'custom',
      title: 'Department fields',
      description: 'Extra details your department records.',
      schema: customSchema,
      skipIf: (_d, c) => c.customFields.length === 0,
      Component: CustomFields,
      summary: (v, _d, c) => c.customFields.map((d) => {
        const val = v[d.key];
        const shown = Array.isArray(val) ? val.join(', ') : typeof val === 'boolean' ? (val ? 'Yes' : 'No') : s(val);
        return { label: d.label, value: shown || '—' };
      }),
    },
    {
      key: 'invite',
      title: 'Invitation',
      description: 'Let them sign in to SomaOS.',
      schema: memberInviteStepSchema,
      defaults: () => ({ sendInvite: false }),
      Component: Invite,
      summary: (v, d) => [{ label: 'Sign-in invitation', value: v.sendInvite && d.identity?.email ? `Will be emailed to ${s(d.identity.email)}` : 'Not sent' }],
    },
  ],
  review: {
    title: 'Review and save',
    description: 'Nothing is saved until you press Add member. Then the member, their assignment, roles and credentials are saved together, and the invitation is queued if you chose it.',
    submitLabel: 'Add member',
  },
  commit: (data) =>
    addMemberFromWizard({
      identity: data.identity,
      placement: data.placement,
      roles: data.roles,
      credentials: data.credentials,
      custom: data.custom ?? {},
      invite: { sendInvite: data.invite?.sendInvite === true && !!data.identity?.email },
    }),
  Done: function Done({ result, context, restart }) {
    const creds = ((result.details?.credentials as { id: string; label: string }[] | undefined) ?? []);
    const name = s(result.details?.name);
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          {result.href && <Link className="inline-flex min-h-11 items-center underline" href={result.href}>Open {name}&apos;s page</Link>}
          <Button type="button" variant="secondary" onClick={restart}>Add another member</Button>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/members">Back to the member list</Link>
        </div>
        {context.can.upload && creds.length > 0 && (
          <div className="space-y-3">
            <h3 className="font-semibold">Attach certificates (optional)</h3>
            {creds.map((c) => (
              <FileUpload key={c.id} entity="member_credential" entityId={c.id} label={`Upload document for ${c.label}`} fieldLabel={`${c.label} document`} />
            ))}
          </div>
        )}
      </div>
    );
  },
};

export function AddMemberWizard({ context, saved }: { context: AddMemberContext; saved: SavedProgress }) {
  return <Wizard definition={addMemberWizard} context={context} saved={saved} exitHref="/admin/members" />;
}
