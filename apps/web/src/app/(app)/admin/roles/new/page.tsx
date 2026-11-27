import { PERMISSIONS, type Permission } from '@soma/auth';
import { Forbidden } from '@/components/forbidden';
import { CAPABILITY_GROUPS, ungroupedPermissions } from '@/lib/capability-groups';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadWizardProgress } from '@/server/wizard-progress';
import { NewRoleWizard, type NewRoleContext } from './new-role-wizard';

/** The "New role" wizard: name → capabilities in plain language → fine-tune → review. */
export default async function NewRolePage() {
  const ctx = await getRequestContext();
  const d = check(ctx, 'admin.roles.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const keys = await withCtxDb(ctx, (tx) => tx<{ key: string }[]>`select key from roles limit 1000`);
  // Only permissions the caller holds department-wide can go in a role they create (the database refuses others).
  const grantable = (p: Permission) => check(ctx, p).allowed;
  const toOpt = (p: Permission) => ({ key: p, label: PERMISSIONS[p].label });
  const groups = [
    ...CAPABILITY_GROUPS.map((g) => ({ key: g.key, label: g.label, hint: g.hint, permissions: g.permissions.filter(grantable).map(toOpt) })),
    { key: 'other', label: 'Other', hint: 'Permissions not in any group above.', permissions: ungroupedPermissions().filter(grantable).map(toOpt) },
  ];
  const context: NewRoleContext = {
    groups,
    notGrantable: (Object.keys(PERMISSIONS) as Permission[]).filter((p) => !grantable(p)).length,
    existingKeys: keys.map((k) => k.key),
  };
  const saved = await loadWizardProgress(ctx, 'new-role');
  return <NewRoleWizard context={context} saved={saved} />;
}
