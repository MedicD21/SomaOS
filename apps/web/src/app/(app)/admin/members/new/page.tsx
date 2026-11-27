import { isPermission } from '@soma/auth';
import { localDateOf, type Validity } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, hasAny, t, withCtxDb } from '@/server/context';
import { loadFieldDefs } from '@/server/custom-fields';
import { loadWizardProgress } from '@/server/wizard-progress';
import { AddMemberWizard, type AddMemberContext } from './add-member-wizard';

/** The add-member wizard. Loads the options each step needs; the wizard itself runs in the browser. */
export default async function NewMemberPage() {
  const ctx = await getRequestContext();
  const d = check(ctx, 'admin.members.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const can = {
    roles: check(ctx, 'admin.roles.manage').allowed,
    credentials: check(ctx, 'credentials.manage').allowed,
    upload: check(ctx, 'credentials.manage').allowed && hasAny(ctx, 'files.upload'),
  };

  const data = await withCtxDb(ctx, async (tx) => ({
    ranks: [...(await tx<{ id: string; label: string }[]>`select id, label from ranks order by sort`)],
    units: [...(await tx<{ id: string; name: string; type: string }[]>`
      select ou.id, ou.name, t.label as type from org_units ou join org_unit_types t on t.id = ou.type_id
      where ou.status = 'active' order by ou.path`)],
    shifts: [...(await tx<{ id: string; label: string }[]>`select id, label from shifts order by sort, label`)],
    roles: can.roles
      ? [...(await tx<{ id: string; key: string; label: string; description: string | null; permissions: string[] }[]>`
          select r.id, r.key, r.label, r.description,
                 coalesce((select array_agg(rp.permission) from role_permissions rp where rp.role_id = r.id), '{}') as permissions
          from roles r order by r.label`)]
      : [],
    types: can.credentials
      ? [...(await tx<{ id: string; label: string; validity: Validity }[]>`
          select id, label, validity from credential_types where status = 'active' order by label`)]
      : [],
    defs: await loadFieldDefs(tx, 'member'),
  }));

  const context: AddMemberContext = {
    ranks: data.ranks.map((r) => ({ value: r.id, label: r.label })),
    units: data.units.map((u) => ({ value: u.id, label: `${u.name} (${u.type})` })),
    shifts: data.shifts.map((s) => ({ value: s.id, label: s.label })),
    // Only roles the caller could grant: the database refuses a role with a permission they do not hold department-wide.
    roles: data.roles
      .filter((r) => r.permissions.every((p) => isPermission(p) && check(ctx, p).allowed))
      .map((r) => ({ value: r.id, label: r.label, key: r.key, hint: r.description ?? `${r.permissions.length} permission${r.permissions.length === 1 ? '' : 's'}` })),
    credentialTypes: data.types.map((ty) => ({ value: ty.id, label: ty.label, validity: ty.validity })),
    customFields: data.defs.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, options: f.options })),
    can,
    terms: { member: t(ctx, 'member', 'Member'), station: t(ctx, 'station', 'Station'), shift: t(ctx, 'shift', 'Shift') },
    today: localDateOf(new Date(), ctx.tenant.timezone),
  };
  const saved = await loadWizardProgress(ctx, 'add-member');
  return <AddMemberWizard context={context} saved={saved} />;
}
