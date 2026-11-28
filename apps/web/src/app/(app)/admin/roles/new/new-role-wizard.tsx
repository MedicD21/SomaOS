'use client';
import Link from 'next/link';
import { useEffect } from 'react';
import { z } from 'zod';
import { keyFromLabel, roleBasicsStepSchema, rolePermissionsStepSchema } from '@soma/validators';
import { Button } from '@/components/ui/button';
import { IDLE, Wizard, WizardCheckboxGroup, WizardText, toFormData, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import { saveRole } from '../actions';

/** A capability group as the wizard shows it: only the permissions the caller may hand out. */
export type RoleGroup = { key: string; label: string; hint: string; permissions: { key: string; label: string }[] };

export type NewRoleContext = {
  groups: RoleGroup[];
  /** Permissions the caller may not grant (they do not hold them department-wide); shown greyed out. */
  notGrantable: number;
  existingKeys: string[];
};
type P = StepProps<NewRoleContext>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const fromGroups = (c: NewRoleContext, keys: string[]) => c.groups.filter((g) => keys.includes(g.key)).flatMap((g) => g.permissions.map((p) => p.key));

function Basics(p: P) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <WizardText step={p} name="label" label="Role name" required hint="For example Engineer, Training officer or Lieutenant." />
      <WizardText step={p} name="key" label="Short key" hint={`Used in exports. Leave blank for "${keyFromLabel(s(p.values.label)) || 'made from the name'}".`} />
    </div>
  );
}

function Capabilities(p: P) {
  return (
    <div className="space-y-3">
      <WizardCheckboxGroup step={p} name="groups" label="This role can…"
        options={p.context.groups.filter((g) => g.permissions.length > 0).map((g) => ({ value: g.key, label: g.label, hint: g.hint }))}
        hint="Pick everything that applies. You can fine-tune the exact permissions on the next step." />
      {p.context.notGrantable > 0 && (
        <p className="text-sm text-muted">{p.context.notGrantable} permission{p.context.notGrantable === 1 ? '' : 's'} you do not hold department-wide cannot be put in a role you create.</p>
      )}
    </div>
  );
}

function FineTune(p: P) {
  const chosen = Array.isArray(p.values.permissions) ? (p.values.permissions as string[]) : [];
  const toggle = (k: string, on: boolean) => p.set('permissions', on ? [...chosen, k] : chosen.filter((x) => x !== k));
  const groups = (p.data.capabilities?.groups as string[] | undefined) ?? [];
  const basis = JSON.stringify([...groups].sort());
  const reset = () => p.set('permissions', fromGroups(p.context, groups));
  // Defaults are worked out when the wizard opens; when the capabilities picked since then differ, start from them.
  const { set, values, context } = p;
  useEffect(() => {
    if (values.basedOn === basis) return;
    set('permissions', fromGroups(context, JSON.parse(basis) as string[]));
    set('basedOn', basis);
  }, [basis, values.basedOn, set, context]);
  const error = p.errors.permissions;
  return (
    <div className="space-y-4">
      <p aria-live="polite">{chosen.length} permission{chosen.length === 1 ? '' : 's'} chosen.</p>
      {error && <p id={`${p.idPrefix}-permissions-error`} className="text-sm text-danger">{error}</p>}
      {p.context.groups.filter((g) => g.permissions.length > 0).map((g) => (
        <fieldset key={g.key} className="space-y-1 rounded-md border border-line p-3">
          <legend className="px-1 font-medium">{g.label}</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {g.permissions.map((perm) => (
              <label key={perm.key} className="inline-flex min-h-11 items-start gap-2 py-2">
                <input type="checkbox" className="mt-0.5 h-5 w-5" checked={chosen.includes(perm.key)} onChange={(e) => toggle(perm.key, e.target.checked)} />
                <span>{perm.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <Button type="button" variant="secondary" onClick={reset}>Reset to the capabilities I picked</Button>
    </div>
  );
}

export const newRoleWizard: WizardDefinition<NewRoleContext> = {
  key: 'new-role',
  title: 'New role',
  description: 'Name the role, pick what it can do in plain words, then fine-tune.',
  steps: [
    {
      key: 'basics',
      title: 'Name',
      description: 'What the role is called.',
      schema: (c) => roleBasicsStepSchema.refine((v) => !c.existingKeys.includes(v.key ?? keyFromLabel(v.label)), { path: ['label'], message: 'A role with that key already exists. Choose another name or key.' }),
      defaults: () => ({ label: '', key: '' }),
      Component: Basics,
      summary: (v) => [{ label: 'Name', value: s(v.label) }, { label: 'Key', value: s(v.key) || keyFromLabel(s(v.label)) }],
    },
    {
      key: 'capabilities',
      title: 'What it can do',
      description: 'Choose capabilities in plain language.',
      schema: z.object({ groups: z.array(z.string()).min(1, 'Choose at least one capability') }),
      defaults: () => ({ groups: [] }),
      Component: Capabilities,
      summary: (v, _d, c) => [{ label: 'Capabilities', value: ((v.groups as string[] | undefined) ?? []).map((k) => c.groups.find((g) => g.key === k)?.label ?? k).join(', ') }],
    },
    {
      key: 'permissions',
      title: 'Fine-tune',
      description: 'The exact permissions, preselected from your choices.',
      schema: rolePermissionsStepSchema,
      defaults: (c, d) => ({ permissions: fromGroups(c, (d.capabilities?.groups as string[] | undefined) ?? []) }),
      Component: FineTune,
      summary: (v, _d, c) => {
        const chosen = (v.permissions as string[] | undefined) ?? [];
        const labels = c.groups.flatMap((g) => g.permissions).filter((p) => chosen.includes(p.key)).map((p) => p.label);
        return [{ label: `${chosen.length} permissions`, value: labels.join('; ') }];
      },
    },
  ],
  review: {
    title: 'Review and create',
    description: 'Creating the role does not give it to anyone. Give it to members on the Grants page, for the whole department or one station.',
    submitLabel: 'Create role',
  },
  commit: async (data) => {
    const label = s(data.basics?.label);
    const r = await saveRole(null, IDLE, toFormData({ label, key: s(data.basics?.key) || keyFromLabel(label), permissions: (data.permissions?.permissions as string[] | undefined) ?? [] }));
    const errs = r.fieldErrors ? Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k.startsWith('permissions') ? 'permissions.permissions' : `basics.${k}`, v])) : undefined;
    return { ...r, fieldErrors: errs, href: '/admin/roles' };
  },
  Done: function Done({ result, restart }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/grants">Give it to members</Link>
          <Button type="button" variant="secondary" onClick={restart}>Create another role</Button>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/roles">Back to roles</Link>
        </div>
      </div>
    );
  },
};

export function NewRoleWizard({ context, saved }: { context: NewRoleContext; saved: SavedProgress }) {
  return <Wizard definition={newRoleWizard} context={context} saved={saved} exitHref="/admin/roles" />;
}
