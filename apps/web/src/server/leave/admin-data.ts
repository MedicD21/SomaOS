import 'server-only';
import type { Tx } from '@/server/db';
import { listPolicyVersions, type PolicyVersion } from './policies';

/** Leave configuration as the overview page and the leave setup wizard show it (RLS applies). */

export type LeaveBankRow = { id: string; key: string; label: string; archived: boolean };
export type LeaveTypeRow = {
  id: string;
  label: string;
  bank_label: string | null;
  lead_time_days: number;
  requires_documentation: boolean;
  audience: 'member' | 'officer';
  use_limit_count: number | null;
  use_limit_period: 'calendar_year' | 'rolling_12_months' | null;
  min_hours_per_use: number | null;
  archived: boolean;
};
export type ExpiryReviewRow = { id: string; member: string; bank: string; due: string; hours: number };

export async function loadBanks(tx: Tx): Promise<LeaveBankRow[]> {
  return [...(await tx<LeaveBankRow[]>`
    select id, key, label, archived_at is not null as archived from leave_banks order by archived_at nulls first, label`)];
}

export async function loadTypes(tx: Tx): Promise<LeaveTypeRow[]> {
  return [...(await tx<LeaveTypeRow[]>`
    select t.id, t.label, b.label as bank_label, t.lead_time_days, t.requires_documentation, t.audience,
           t.use_limit_count, t.use_limit_period, t.min_hours_per_use::float8 as min_hours_per_use,
           t.archived_at is not null as archived
    from leave_types t left join leave_banks b on b.id = t.bank_id order by t.archived_at nulls first, t.sort, t.label`)];
}

/** Policy versions per active bank key. */
export async function loadPolicyVersions(tx: Tx, banks: LeaveBankRow[]): Promise<Record<string, PolicyVersion[]>> {
  const out: Record<string, PolicyVersion[]> = {};
  for (const b of banks) if (!b.archived) out[b.key] = await listPolicyVersions(tx, b.key);
  return out;
}

/** Aged hours held for a leave manager's decision, oldest first (bounded). */
export async function loadPendingExpiryReviews(tx: Tx): Promise<ExpiryReviewRow[]> {
  return [...(await tx<ExpiryReviewRow[]>`
    select r.id, m.last_name || ', ' || m.first_name as member, b.label as bank, r.due_date::text as due, r.hours::float8 as hours
    from leave_expiry_reviews r join members m on m.id = r.member_id join leave_banks b on b.id = r.bank_id
    where r.status = 'pending' order by r.due_date, m.last_name limit 200`)];
}

export function policyStatus(versions: PolicyVersion[]): string {
  const current = versions.find((v) => v.status === 'approved' && v.toDate === null);
  const draft = versions.find((v) => v.status === 'draft');
  const parts: string[] = [];
  if (current) parts.push(`Approved v${current.version}${current.fromDate ? ` from ${current.fromDate}` : ''}`);
  if (draft) parts.push(`Draft v${draft.version} — not in effect until approved`);
  return parts.length ? parts.join(' · ') : 'No policy yet';
}
