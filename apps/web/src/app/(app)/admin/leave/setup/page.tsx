import { Forbidden } from '@/components/forbidden';
import type { Doc } from '@/components/rule-builder/path';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadBanks, loadPolicyVersions, loadTypes, policyStatus } from '@/server/leave/admin-data';
import { BLANK_POLICY } from '@/server/leave/policies';
import { loadWizardProgress } from '@/server/wizard-progress';
import { LeaveSetupWizard, type LeaveSetupContext } from './leave-setup-wizard';

/**
 * Guided leave setup: banks → leave types → accrual policy per bank → finish. Each step embeds the
 * existing leave forms and rule workbench, so it saves through the same server actions as the overview.
 */
export default async function LeaveSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('leave')) return <Forbidden reason="leave is not enabled for this department" />;
  const d = check(ctx, 'leave.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => {
    const banks = await loadBanks(tx);
    const types = await loadTypes(tx);
    const versions = await loadPolicyVersions(tx, banks);
    const members = [...(await tx<{ id: string; label: string }[]>`
      select id, last_name || ', ' || first_name as label from members where status <> 'separated' order by last_name, first_name limit 2000`)];
    return { banks, types, versions, members };
  });

  const active = data.banks.filter((b) => !b.archived);
  const context: LeaveSetupContext = {
    banks: active.map((b) => ({ id: b.id, key: b.key, label: b.label })),
    types: data.types.filter((t) => !t.archived).map((t) => ({
      id: t.id,
      label: t.label,
      bank: t.bank_label,
      leadTimeDays: t.lead_time_days,
      requiresDocumentation: t.requires_documentation,
      audience: t.audience,
      useLimit: { count: t.use_limit_count, period: t.use_limit_period, minHours: t.min_hours_per_use },
    })),
    policies: active.map((b) => {
      const versions = data.versions[b.key] ?? [];
      const draft = versions.find((v) => v.status === 'draft') ?? null;
      const basis = draft ?? versions.find((v) => v.status === 'approved') ?? null;
      return {
        bankKey: b.key,
        bankLabel: b.label,
        status: policyStatus(versions),
        hasPolicy: basis !== null,
        initial: (basis?.payload ?? BLANK_POLICY) as unknown as Doc,
        draftVersion: draft?.version ?? null,
        savedPayload: (draft?.payload ?? null) as unknown as Doc | null,
        versions: versions.map((v) => ({ version: v.version, status: v.status, fromDate: v.fromDate, payload: v.payload })),
      };
    }),
    members: data.members,
    canApprove: check(ctx, 'admin.config.manage').allowed,
  };
  const saved = await loadWizardProgress(ctx, 'leave-setup');
  return <LeaveSetupWizard context={context} saved={saved} />;
}
