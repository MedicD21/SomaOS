import { ALL_PERMISSIONS, type Permission } from '@soma/auth';

/**
 * Plain-language bundles of permissions for the "New role" wizard. An administrator picks what the
 * role should be able to do ("Approve leave"), then fine-tunes the exact permissions. A permission
 * may appear in only one group; permissions added later that are in no group still show up in the
 * fine-tune step under "Other" (see `ungroupedPermissions`).
 */
export type CapabilityGroup = { key: string; label: string; hint: string; permissions: readonly Permission[] };

export const CAPABILITY_GROUPS: readonly CapabilityGroup[] = [
  {
    key: 'member-basics',
    label: 'Everyday use as a member',
    hint: 'See the roster, request leave, trade and claim shifts, read SOGs, fill in forms, sign up for training, rig checks.',
    permissions: ['scheduling.roster.view', 'scheduling.trade.request', 'scheduling.openshift.claim', 'leave.request', 'documents.view', 'sog.acknowledge',
      'forms.submit', 'training.course.view', 'training.session.view', 'inventory.asset.view', 'inventory.check.perform', 'inventory.stock.view',
      'inventory.stock.use', 'files.view', 'files.upload'],
  },
  {
    key: 'run-shift',
    label: 'Run a shift or station',
    hint: 'Fill and change the roster, approve leave and forms, see who has read SOGs, run training and mark attendance.',
    permissions: ['scheduling.roster.edit', 'scheduling.qualification.override', 'scheduling.mandate.manage', 'leave.approve', 'leave.view', 'forms.approve',
      'sog.report', 'training.session.manage', 'training.attendance.mark', 'inventory.asset.event', 'notifications.send'],
  },
  {
    key: 'people',
    label: 'Manage people',
    hint: 'Add and edit members, record their credentials, manage roles and grants.',
    permissions: ['admin.members.view', 'admin.members.manage', 'credentials.view', 'credentials.manage', 'admin.roles.manage'],
  },
  {
    key: 'department-setup',
    label: 'Set up the department',
    hint: 'Department settings, org structure, ranks, shifts, custom fields, shift patterns and seats, and approving configuration.',
    permissions: ['admin.tenant.manage', 'admin.org.manage', 'admin.custom_fields.manage', 'admin.config.manage', 'scheduling.config.manage'],
  },
  {
    key: 'pay-leave',
    label: 'Run pay and leave',
    hint: 'Leave banks and balances, pay codes, rates and payroll.',
    permissions: ['leave.manage', 'pay.view', 'pay.manage'],
  },
  {
    key: 'documents',
    label: 'Manage documents and forms',
    hint: 'Folders and documents, publishing SOGs, assigning required reading, building forms and seeing all submissions.',
    permissions: ['documents.manage', 'documents.publish', 'documents.backdate', 'sog.assign', 'forms.manage', 'forms.view_all'],
  },
  {
    key: 'training',
    label: 'Manage training',
    hint: 'Courses and requirements, correcting attendance, seeing who is due.',
    permissions: ['training.course.manage', 'training.attendance.manage', 'training.compliance.view'],
  },
  {
    key: 'inventory',
    label: 'Manage apparatus and supplies',
    hint: 'Asset types and assets, checklist templates, receiving stock and par levels.',
    permissions: ['inventory.asset.manage', 'inventory.check.manage', 'inventory.stock.manage'],
  },
  {
    key: 'custody-handling',
    label: 'Handle controlled substances',
    hint: 'Record custody movements and counts, and witness them for others.',
    permissions: ['custody.record', 'custody.witness'],
  },
  {
    key: 'custody-oversight',
    label: 'Oversee controlled substances',
    hint: 'Read every custody record, manage the catalogue, resolve discrepancies.',
    permissions: ['custody.audit', 'custody.manage'],
  },
  {
    key: 'audit',
    label: 'Read the audit log',
    hint: 'See every change, with who made it and when.',
    permissions: ['admin.audit.view'],
  },
];

/** Every permission of the chosen groups, in catalogue order. */
export function permissionsForGroups(keys: readonly string[]): Permission[] {
  const chosen = new Set(CAPABILITY_GROUPS.filter((g) => keys.includes(g.key)).flatMap((g) => g.permissions));
  return ALL_PERMISSIONS.filter((p) => chosen.has(p));
}

/** Permissions that are in no group (shown as "Other" in the fine-tune step). */
export function ungroupedPermissions(): Permission[] {
  const grouped = new Set(CAPABILITY_GROUPS.flatMap((g) => g.permissions));
  return ALL_PERMISSIONS.filter((p) => !grouped.has(p));
}

/** Groups whose permissions are all held, for describing an existing permission list. */
export function groupsCoveredBy(permissions: readonly string[]): CapabilityGroup[] {
  return CAPABILITY_GROUPS.filter((g) => g.permissions.every((p) => permissions.includes(p)));
}
