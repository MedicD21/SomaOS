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
  // CSV import: the wizard's own permission is the lowest common one; each target's permission is checked again on upload and in SQL.
  'csv-import': { title: 'Import from a spreadsheet', href: '/admin/import', permission: 'admin.members.view', progress: 'personal' },
} as const satisfies Record<string, WizardMeta>;

export type WizardKey = keyof typeof WIZARDS;

export function isWizardKey(key: string): key is WizardKey {
  return Object.hasOwn(WIZARDS, key);
}
