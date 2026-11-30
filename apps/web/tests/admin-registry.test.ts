import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPermission } from '@soma/auth';
import { describe, expect, it } from 'vitest';
import { ADMIN_GROUPS, ADMIN_ITEMS, activeAdminHref, registryProblems, visibleAdminSections, type AdminNavItem } from '@/lib/admin-registry';
import { WIZARDS, isWizardKey } from '@/components/wizard/registry';

const adminDir = fileURLToPath(new URL('../src/app/(app)/admin', import.meta.url));

describe('admin registry', () => {
  it('has no problems: unique hrefs, known groups, at least one permission', () => {
    expect(registryProblems()).toEqual([]);
    const dup: AdminNavItem[] = [ADMIN_ITEMS[0]!, ADMIN_ITEMS[0]!];
    expect(registryProblems(dup)).toEqual([`duplicate href ${ADMIN_ITEMS[0]!.href}`]);
  });

  it('uses real permissions, known wizards, and every href has a page', () => {
    for (const i of ADMIN_ITEMS) {
      for (const p of i.anyOf) expect(isPermission(p), `${i.href}: ${p}`).toBe(true);
      if (i.wizard) expect(isWizardKey(i.wizard), `${i.href}: wizard ${i.wizard}`).toBe(true);
      const page = join(adminDir, i.href.replace(/^\/admin\//, ''), 'page.tsx');
      expect(statSync(page, { throwIfNoEntry: false })?.isFile(), `${i.href} has no page.tsx`).toBe(true);
    }
    for (const w of Object.values(WIZARDS)) {
      const page = join(adminDir, w.href.replace(/^\/admin\//, ''), 'page.tsx');
      expect(statSync(page, { throwIfNoEntry: false })?.isFile(), `${w.href} has no page.tsx`).toBe(true);
    }
  });

  it('lists every admin page directory (nothing is left out of the navigation)', () => {
    const top = readdirSync(adminDir).filter((d) => statSync(join(adminDir, d)).isDirectory());
    const covered = new Set(ADMIN_ITEMS.map((i) => i.href.split('/')[2]));
    // Pages reached from inside another page rather than from the menu.
    const notInMenu = new Set<string>([]);
    expect(top.filter((d) => !covered.has(d) && !notInMenu.has(d))).toEqual([]);
  });

  it('filters by module and permission, hides empty groups, applies terminology', () => {
    const viewer = {
      enabledModules: ['scheduling'],
      has: (p: string) => p === 'admin.org.manage' || p === 'scheduling.config.manage' || p === 'leave.manage',
      term: (k: string, fallback: string) => (k === 'shifts' ? 'Platoons' : fallback),
    };
    const sections = visibleAdminSections(viewer);
    expect(sections.map((s) => s.key)).toEqual(['department', 'scheduling']); // leave module is off
    expect(sections[0]!.items.map((i) => i.label)).toEqual(['Org structure', 'Ranks', 'Platoons']);
    expect(sections[1]!.items.map((i) => i.href)).toEqual([
      '/admin/scheduling/patterns',
      '/admin/scheduling/seats',
      '/admin/scheduling/staffing',
      '/admin/scheduling/credential-types',
      '/admin/scheduling/setup',
      '/admin/scheduling/trades',
    ]);
    expect(visibleAdminSections({ enabledModules: [], has: () => false })).toEqual([]);
  });

  it('keeps groups in display order', () => {
    const viewer = { enabledModules: ADMIN_ITEMS.map((i) => i.module), has: () => true };
    expect(visibleAdminSections(viewer).map((s) => s.key)).toEqual(ADMIN_GROUPS.map((g) => g.key));
  });

  it('highlights the longest matching href', () => {
    const hrefs = ['/admin/members', '/admin/scheduling/seats', '/admin/setup'];
    expect(activeAdminHref('/admin/members/123', hrefs)).toBe('/admin/members');
    expect(activeAdminHref('/admin/members', hrefs)).toBe('/admin/members');
    expect(activeAdminHref('/admin/membership', hrefs)).toBeNull();
    expect(activeAdminHref('/admin', hrefs)).toBeNull();
    expect(activeAdminHref('/admin/members/new', [...hrefs, '/admin/members/new'])).toBe('/admin/members/new');
  });
});
