import type { Permission } from '@soma/auth';

/**
 * Admin navigation registry: groups, and the items inside them.
 *
 * This file is plain data plus pure functions (no server-only imports), so the server layout,
 * the client nav and unit tests all share it. To add an admin page:
 *   1. Append one ADMIN_ITEMS entry at the end of its group's block (see docs/DEVELOPMENT.md,
 *      "Wizards and admin navigation").
 *   2. Optionally add a setup-status probe in `src/server/setup-status.ts` (keyed by href).
 * Items are shown only when their module is enabled ('admin' is always on) and the caller holds
 * at least one `anyOf` permission. Groups with no visible items are hidden.
 */

export type AdminGroupKey =
  | 'department'
  | 'people'
  | 'scheduling'
  | 'time-pay-leave'
  | 'training'
  | 'documents'
  | 'inventory'
  | 'custody'
  | 'compliance';

export type AdminGroup = { key: AdminGroupKey; label: string; description: string };

/** Display order of the groups (sidebar and setup hub). */
export const ADMIN_GROUPS: readonly AdminGroup[] = [
  { key: 'department', label: 'Department', description: 'Name, time zone, stations and units, ranks, shifts and department fields.' },
  { key: 'people', label: 'People', description: 'Members, roles and who may do what where.' },
  { key: 'scheduling', label: 'Scheduling', description: 'Shift pattern, seats, staffing minimums and credentials.' },
  { key: 'time-pay-leave', label: 'Time, pay and leave', description: 'Leave banks and policies, pay codes and pay rules.' },
  { key: 'training', label: 'Training', description: 'Hour categories, courses and requirements.' },
  { key: 'documents', label: 'Documents and forms', description: 'Forms your members fill in and sign.' },
  { key: 'inventory', label: 'Inventory and assets', description: 'Apparatus and equipment, rig checks and supplies.' },
  { key: 'custody', label: 'Controlled substances', description: 'Medications, lots and custody locations.' },
  { key: 'compliance', label: 'Compliance', description: 'Who changed what, and when.' },
];

/** Department terminology keys an item label may follow (see TERMINOLOGY_KEYS in @soma/validators). */
export type AdminTermKey = 'shifts' | 'members' | 'stations' | 'units';

export type AdminNavItem = {
  group: AdminGroupKey;
  /** Page the item opens. Unique across the registry. */
  href: string;
  label: string;
  /** One line for the setup hub. */
  description?: string;
  /** Shown when the caller holds any one of these (in any scope). The page itself still checks. */
  anyOf: readonly Permission[];
  /** Module key that must be enabled; 'admin' is always on. */
  module: string;
  /** Wizard registry key (src/components/wizard/registry.ts) when the item has a guided flow. */
  wizard?: string;
  /** Replace the label with the department's own term (e.g. "Platoons" for shifts). */
  term?: AdminTermKey;
};

/**
 * Every admin page, grouped. Order inside a group is display order; add new entries at the end of
 * their group's block to keep merges simple.
 */
export const ADMIN_ITEMS: readonly AdminNavItem[] = [
  // Department
  { group: 'department', href: '/admin/setup', label: 'Department setup', description: 'Step-by-step setup of the whole department.', anyOf: ['admin.tenant.manage'], module: 'admin', wizard: 'department-setup' },
  { group: 'department', href: '/admin/settings', label: 'Settings', description: 'Name, time zone, terminology and modules.', anyOf: ['admin.tenant.manage'], module: 'admin' },
  { group: 'department', href: '/admin/org', label: 'Org structure', description: 'Battalions, stations and units.', anyOf: ['admin.org.manage'], module: 'admin' },
  { group: 'department', href: '/admin/ranks', label: 'Ranks', description: 'Ranks in order of seniority.', anyOf: ['admin.org.manage'], module: 'admin' },
  { group: 'department', href: '/admin/shifts', label: 'Shifts and platoons', description: 'The shifts (platoons) members work on.', anyOf: ['admin.org.manage'], module: 'admin', term: 'shifts' },
  { group: 'department', href: '/admin/custom-fields', label: 'Custom fields', description: 'Extra fields on members, units and assets.', anyOf: ['admin.custom_fields.manage'], module: 'admin' },

  // People
  { group: 'people', href: '/admin/members', label: 'Members', description: 'Add members step by step, assign and invite them.', anyOf: ['admin.members.view'], module: 'admin', wizard: 'add-member', term: 'members' },
  { group: 'people', href: '/admin/roles', label: 'Roles', description: 'Bundles of permissions.', anyOf: ['admin.roles.manage'], module: 'admin' },
  { group: 'people', href: '/admin/grants', label: 'Grants', description: 'Who holds which role, where and when.', anyOf: ['admin.roles.manage'], module: 'admin' },
  { group: 'people', href: '/admin/import', label: 'Import', description: 'Bring in members, credentials, courses or supply items from a CSV file, step by step.', anyOf: ['admin.members.manage', 'credentials.manage', 'training.course.manage', 'inventory.stock.manage'], module: 'admin', wizard: 'csv-import' },

  // Scheduling
  { group: 'scheduling', href: '/admin/scheduling/patterns', label: 'Shift patterns', description: 'The rotation and when shifts start.', anyOf: ['scheduling.config.manage'], module: 'scheduling' },
  { group: 'scheduling', href: '/admin/scheduling/seats', label: 'Seats', description: 'Positions each unit must staff.', anyOf: ['scheduling.config.manage'], module: 'scheduling' },
  { group: 'scheduling', href: '/admin/scheduling/staffing', label: 'Staffing rules', description: 'Minimum staffing by credential group.', anyOf: ['scheduling.config.manage'], module: 'scheduling' },
  { group: 'scheduling', href: '/admin/scheduling/credential-types', label: 'Credential types', description: 'Certifications and how long they last.', anyOf: ['scheduling.config.manage'], module: 'scheduling' },
  { group: 'scheduling', href: '/admin/scheduling/setup', label: 'Scheduling setup', description: 'Step by step: operational day, patterns, schedules, seats and splits, staffing.', anyOf: ['scheduling.config.manage'], module: 'scheduling', wizard: 'scheduling-setup' },
  { group: 'scheduling', href: '/admin/scheduling/trades', label: 'Trades', description: 'Trade rules (eligibility, payback, hours, same-day limits) and no-shows.', anyOf: ['scheduling.config.manage', 'scheduling.roster.edit'], module: 'scheduling', wizard: 'trade-rules' },

  // Time, pay and leave
  { group: 'time-pay-leave', href: '/admin/leave', label: 'Leave', description: 'Leave banks, types, accrual policies and limits.', anyOf: ['leave.manage'], module: 'leave' },
  { group: 'time-pay-leave', href: '/admin/pay', label: 'Pay', description: 'Pay codes, employee groups, rates and pay rules.', anyOf: ['pay.manage'], module: 'pay' },
  { group: 'time-pay-leave', href: '/admin/leave/setup', label: 'Leave setup', description: 'Step-by-step: leave banks, leave types and accrual policies.', anyOf: ['leave.manage'], module: 'leave', wizard: 'leave-setup' },
  { group: 'time-pay-leave', href: '/admin/holidays', label: 'Holidays', description: 'Paid holidays, their dates and how weekends are observed.', anyOf: ['pay.manage'], module: 'pay', wizard: 'holiday-setup' },
  { group: 'time-pay-leave', href: '/admin/time-signoff', label: 'Time sign-off', description: 'Attestation, approval chain, deadlines and what payroll close checks.', anyOf: ['pay.manage'], module: 'pay', wizard: 'time-signoff-setup' },

  // Training
  { group: 'training', href: '/admin/training', label: 'Training catalog', description: 'Categories, courses and hour requirements.', anyOf: ['training.course.manage'], module: 'training' },
  { group: 'training', href: '/admin/training/setup', label: 'Training setup', description: 'Step by step: categories, CE credit, courses, renewal profiles and requirements.', anyOf: ['training.course.manage'], module: 'training', wizard: 'training-setup' },

  // Documents and forms
  { group: 'documents', href: '/admin/form-definitions', label: 'Form builder', description: 'Build, version and publish forms.', anyOf: ['forms.manage'], module: 'forms' },
  { group: 'documents', href: '/admin/documents', label: 'Document library', description: 'Folders, who sees them, SOG numbering and reading rules.', anyOf: ['documents.manage'], module: 'documents', wizard: 'document-library-setup' },
  { group: 'documents', href: '/admin/sogs', label: 'SOGs', description: 'Publish SOGs step by step and see who has read them.', anyOf: ['documents.publish', 'sog.assign', 'sog.report'], module: 'documents' },

  // Inventory and assets
  { group: 'inventory', href: '/admin/assets', label: 'Asset types', description: 'Kinds of apparatus and equipment.', anyOf: ['inventory.asset.manage'], module: 'inventory' },
  { group: 'inventory', href: '/admin/checklists', label: 'Checklists', description: 'Rig checks and inspections.', anyOf: ['inventory.check.manage'], module: 'inventory' },
  { group: 'inventory', href: '/admin/inventory', label: 'Items and locations', description: 'Supplies, storerooms and par levels.', anyOf: ['inventory.stock.manage'], module: 'inventory' },
  { group: 'inventory', href: '/admin/inventory/setup', label: 'Inventory setup', description: 'Step by step: locations, items, cabinets with PAR, kits, checklists and maintenance.', anyOf: ['inventory.stock.manage'], module: 'inventory', wizard: 'inventory-setup' },

  // Controlled substances
  { group: 'custody', href: '/admin/custody', label: 'Custody', description: 'Medications, lots and custody locations.', anyOf: ['custody.manage'], module: 'custody' },

  // Compliance
  { group: 'compliance', href: '/admin/audit', label: 'Audit log', description: 'Every change, with who, when and why.', anyOf: ['admin.audit.view'], module: 'admin' },
];

/** What the caller can see; built on the server from the request context. */
export type AdminViewer = {
  enabledModules: readonly string[];
  has: (permission: Permission) => boolean;
  /** Department terminology lookup; returns the fallback when the department kept the default. */
  term?: (key: AdminTermKey, fallback: string) => string;
};

/** A visible item, serialisable for client components. */
export type AdminLink = { href: string; label: string; description: string | null; wizard: string | null };
export type AdminSection = { key: AdminGroupKey; label: string; description: string; items: AdminLink[] };

export function isAdminItemVisible(item: AdminNavItem, viewer: AdminViewer): boolean {
  const moduleOn = item.module === 'admin' || viewer.enabledModules.includes(item.module);
  return moduleOn && item.anyOf.some((p) => viewer.has(p));
}

/** The groups and items the viewer may see, in display order; empty groups are left out. */
export function visibleAdminSections(viewer: AdminViewer, items: readonly AdminNavItem[] = ADMIN_ITEMS, groups: readonly AdminGroup[] = ADMIN_GROUPS): AdminSection[] {
  return groups
    .map((g) => ({
      key: g.key,
      label: g.label,
      description: g.description,
      items: items
        .filter((i) => i.group === g.key && isAdminItemVisible(i, viewer))
        .map((i) => ({
          href: i.href,
          label: i.term && viewer.term ? viewer.term(i.term, i.label) : i.label,
          description: i.description ?? null,
          wizard: i.wizard ?? null,
        })),
    }))
    .filter((g) => g.items.length > 0);
}

/**
 * The item a pathname belongs to: the longest href that equals the path or is a parent of it
 * (so /admin/members/123 highlights Members). Returns null for /admin itself.
 */
export function activeAdminHref(pathname: string, hrefs: readonly string[]): string | null {
  let best: string | null = null;
  for (const h of hrefs) {
    if ((pathname === h || pathname.startsWith(`${h}/`)) && (best === null || h.length > best.length)) best = h;
  }
  return best;
}

/** Registry sanity checks used by the unit test: unique hrefs, known groups, at least one permission. */
export function registryProblems(items: readonly AdminNavItem[] = ADMIN_ITEMS, groups: readonly AdminGroup[] = ADMIN_GROUPS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const groupKeys = new Set(groups.map((g) => g.key));
  for (const i of items) {
    if (seen.has(i.href)) problems.push(`duplicate href ${i.href}`);
    seen.add(i.href);
    if (!groupKeys.has(i.group)) problems.push(`${i.href}: unknown group ${i.group}`);
    if (i.anyOf.length === 0) problems.push(`${i.href}: needs at least one permission`);
    if (!i.href.startsWith('/admin/')) problems.push(`${i.href}: admin items live under /admin/`);
  }
  return problems;
}
