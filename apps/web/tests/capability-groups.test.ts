import { isPermission } from '@soma/auth';
import { describe, expect, it } from 'vitest';
import { CAPABILITY_GROUPS, groupsCoveredBy, permissionsForGroups, ungroupedPermissions } from '@/lib/capability-groups';

describe('capability groups', () => {
  it('use only real permissions, each in at most one group, with unique keys', () => {
    const seen = new Map<string, string>();
    for (const g of CAPABILITY_GROUPS) {
      for (const p of g.permissions) {
        expect(isPermission(p), `${g.key}: ${p}`).toBe(true);
        expect(seen.get(p), `${p} is in ${seen.get(p)} and ${g.key}`).toBeUndefined();
        seen.set(p, g.key);
      }
    }
    expect(new Set(CAPABILITY_GROUPS.map((g) => g.key)).size).toBe(CAPABILITY_GROUPS.length);
  });

  it('lists permissions that are in no group, so the wizard can offer them under "Other"', () => {
    for (const p of ungroupedPermissions()) expect(CAPABILITY_GROUPS.some((g) => g.permissions.includes(p))).toBe(false);
  });

  it('expands groups to permissions and describes a permission list', () => {
    const perms = permissionsForGroups(['audit', 'custody-handling']);
    expect(perms.sort()).toEqual(['admin.audit.view', 'custody.record', 'custody.witness'].sort());
    expect(groupsCoveredBy(perms).map((g) => g.key).sort()).toEqual(['audit', 'custody-handling']);
  });
});
