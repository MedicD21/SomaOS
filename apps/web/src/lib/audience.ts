import type { ReadingAudience } from '@soma/validators';

/** Turns a saved reading audience into wizard step answers (audience, orgUnitIds, roleIds, rankIds, shiftIds). */
export function audienceToStep(a: ReadingAudience) {
  if ('all' in a) return { audience: 'all', orgUnitIds: [] as string[], roleIds: [] as string[], rankIds: [] as string[], shiftIds: [] as string[] };
  return { audience: 'custom', orgUnitIds: a.org_unit_ids, roleIds: a.role_ids, rankIds: a.rank_ids, shiftIds: a.shift_ids };
}
