import 'server-only';
import type { Permission } from '@soma/auth';
import type { RequestContext } from './context';
import { hasAny, t } from './context';
import { ADMIN_ITEMS, visibleAdminSections, type AdminLink, type AdminSection, type AdminViewer } from '@/lib/admin-registry';

export { ADMIN_GROUPS, ADMIN_ITEMS } from '@/lib/admin-registry';
export type { AdminNavItem, AdminSection } from '@/lib/admin-registry';

export type NavItem = { href: string; label: string; module: string; anyOf?: Permission[] };

/** Navigation registry. Modules append entries as they ship. */
export const NAV: NavItem[] = [
  { href: '/', label: 'Dashboard', module: 'core' },
  { href: '/schedule', label: 'My schedule', module: 'scheduling' },
  { href: '/roster', label: 'Roster', module: 'scheduling', anyOf: ['scheduling.roster.view'] },
  { href: '/trades', label: 'Shift trades', module: 'scheduling', anyOf: ['scheduling.trade.request', 'scheduling.roster.edit'] },
  { href: '/open-shifts', label: 'Open shifts', module: 'scheduling', anyOf: ['scheduling.openshift.claim', 'scheduling.roster.edit'] },
  { href: '/mandate', label: 'Mandate list', module: 'scheduling', anyOf: ['scheduling.roster.view', 'scheduling.mandate.manage'] },
  { href: '/daily', label: 'Daily summary', module: 'scheduling', anyOf: ['scheduling.roster.view'] },
  { href: '/pay', label: 'Pay', module: 'pay', anyOf: ['pay.view', 'pay.manage'] },
  { href: '/time', label: 'Time', module: 'pay', anyOf: ['scheduling.roster.edit', 'pay.manage'] },
  { href: '/training', label: 'Training', module: 'training', anyOf: ['training.session.view', 'training.session.manage'] },
  { href: '/training/compliance', label: 'Compliance', module: 'training', anyOf: ['training.compliance.view'] },
  { href: '/training/renewals', label: 'Renewals', module: 'training', anyOf: ['training.session.view', 'training.compliance.view'] },
  { href: '/documents', label: 'Documents', module: 'documents', anyOf: ['documents.view', 'documents.manage'] },
  { href: '/sogs', label: 'SOGs', module: 'documents', anyOf: ['sog.acknowledge', 'sog.report', 'sog.assign'] },
  { href: '/forms', label: 'Forms', module: 'forms', anyOf: ['forms.submit', 'forms.approve', 'forms.manage', 'forms.view_all'] },
  { href: '/assets', label: 'Assets', module: 'inventory', anyOf: ['inventory.asset.view'] },
  { href: '/checks', label: 'Checks', module: 'inventory', anyOf: ['inventory.check.perform', 'inventory.asset.view'] },
  { href: '/inventory', label: 'Inventory', module: 'inventory', anyOf: ['inventory.stock.view'] },
  { href: '/custody', label: 'Custody', module: 'custody', anyOf: ['custody.record', 'custody.witness', 'custody.audit', 'custody.manage'] },
  { href: '/leave', label: 'My leave', module: 'leave', anyOf: ['leave.request'] },
  { href: '/leave/approvals', label: 'Leave approvals', module: 'leave', anyOf: ['leave.approve'] },
  { href: '/timesheets', label: 'Time sheets', module: 'pay', anyOf: ['timesheet.sign', 'timesheet.approve'] },
  { href: '/timesheets/approvals', label: 'Time sheet approvals', module: 'pay', anyOf: ['timesheet.approve'] },
  {
    href: '/admin',
    label: 'Admin',
    module: 'admin',
    // Anyone who can see at least one admin page.
    anyOf: [...new Set(ADMIN_ITEMS.flatMap((i) => i.anyOf))],
  },
];

export function visibleNav(ctx: RequestContext, items: NavItem[] = NAV): NavItem[] {
  return items
    .filter((i) => i.module === 'core' || ctx.tenant.enabledModules.includes(i.module))
    .filter((i) => !i.anyOf || i.anyOf.some((p) => hasAny(ctx, p)))
    .map((i) => ({ ...i, label: t(ctx, `nav.${i.href}`, i.label) }));
}

/** The caller as the admin registry sees them: enabled modules, permissions held, terminology. */
export function adminViewer(ctx: RequestContext): AdminViewer {
  return {
    enabledModules: ctx.tenant.enabledModules,
    has: (p) => hasAny(ctx, p),
    term: (key, fallback) => t(ctx, key, fallback),
  };
}

/** Grouped admin navigation the caller may see (see src/lib/admin-registry.ts). */
export function visibleAdminSectionsFor(ctx: RequestContext): AdminSection[] {
  return visibleAdminSections(adminViewer(ctx));
}

/** Flat list of the admin links the caller may see, in display order. */
export function visibleAdminNav(ctx: RequestContext): AdminLink[] {
  return visibleAdminSectionsFor(ctx).flatMap((g) => g.items);
}
