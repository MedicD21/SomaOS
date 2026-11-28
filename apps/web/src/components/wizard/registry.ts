import type { Permission } from '@soma/auth';

/**
 * Wizard registry: the server-side facts about each wizard. The server reads it to decide who may
 * save a wizard's progress (the permission is never taken from the browser) and the setup hub reads
 * it for titles and links. The steps themselves live in each wizard's own client module.
 *
 * To add a wizard, add an entry here, then build its definition (see docs/DEVELOPMENT.md,
 * "Wizards and admin navigation").
 */
export type WizardMeta = {
  title: string;
  /** Page that runs the wizard. */
  href: string;
  /** Needed to read or save the wizard's progress; the wizard's commit checks its own permissions too. */
  permission: Permission;
  /**
   * 'department': one shared draft for the department (e.g. department setup).
   * 'personal': each user has their own draft (e.g. adding a member).
   */
  progress: 'department' | 'personal';
};

export const WIZARDS = {
  'department-setup': { title: 'Department setup', href: '/admin/setup', permission: 'admin.tenant.manage', progress: 'department' },
  'add-member': { title: 'Add a member', href: '/admin/members/new', permission: 'admin.members.manage', progress: 'personal' },
  'scheduling-setup': { title: 'Scheduling setup', href: '/admin/scheduling/setup', permission: 'scheduling.config.manage', progress: 'department' },
  'leave-setup': { title: 'Leave setup', href: '/admin/leave/setup', permission: 'leave.manage', progress: 'department' },
  'trade-rules': { title: 'Trade rules', href: '/admin/scheduling/trades/setup', permission: 'scheduling.config.manage', progress: 'department' },
  'holiday-setup': { title: 'Add a holiday', href: '/admin/holidays/new', permission: 'pay.manage', progress: 'personal' },
  'document-library-setup': { title: 'Document library setup', href: '/admin/documents/setup', permission: 'documents.manage', progress: 'department' },
  'publish-document': { title: 'Publish a document or SOG', href: '/admin/documents/publish', permission: 'documents.publish', progress: 'personal' },
  'new-form': { title: 'New form', href: '/admin/form-definitions/new-form', permission: 'forms.manage', progress: 'personal' },
  'custody-setup': { title: 'Controlled-substance setup', href: '/admin/custody/setup', permission: 'custody.manage', progress: 'department' },
  'new-role': { title: 'New role', href: '/admin/roles/new', permission: 'admin.roles.manage', progress: 'personal' },
  'time-signoff-setup': { title: 'Time sign-off setup', href: '/admin/time-signoff/setup', permission: 'pay.manage', progress: 'department' },
  'training-setup': { title: 'Training setup', href: '/admin/training/setup', permission: 'training.course.manage', progress: 'department' },
  // CSV import: the wizard's own permission is the lowest common one; each target's permission is checked again on upload and in SQL.
  'csv-import': { title: 'Import from a spreadsheet', href: '/admin/import', permission: 'admin.members.view', progress: 'personal' },
  'inventory-setup': { title: 'Inventory setup', href: '/admin/inventory/setup', permission: 'inventory.stock.manage', progress: 'department' },
  'asset-setup': { title: 'Asset setup', href: '/admin/assets/setup', permission: 'inventory.asset.manage', progress: 'department' },
  'checklist-setup': { title: 'Checklist setup', href: '/admin/checklists/setup', permission: 'inventory.check.manage', progress: 'department' },
} as const satisfies Record<string, WizardMeta>;

export type WizardKey = keyof typeof WIZARDS;

export function isWizardKey(key: string): key is WizardKey {
  return Object.hasOwn(WIZARDS, key);
}
