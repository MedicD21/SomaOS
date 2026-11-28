import Link from 'next/link';
import { describeAccrualPolicy, localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadBanks, loadPendingExpiryReviews, loadPolicyVersions, loadTypes, policyStatus } from '@/server/leave/admin-data';
import { AddLimitForm, AdjustForm, ArchiveBankForm, ArchiveLimitForm, ArchiveTypeForm, ExpiryDecisionForms } from './forms';
import { describeUseLimit } from '@/lib/leave-use-limit';

type Limit = { id: string; label: string; max: number; unit: string | null; shift: string | null; type: string | null; from: string; archived: boolean };
type Entry = { id: string; when: string; member: string; bank: string; kind: string; hours: number; note: string | null };

const SETUP = '/admin/leave/setup';
const linkClass = 'inline-flex min-h-11 items-center underline';

/**
 * Leave overview: what is configured, with links into the leave setup wizard where banks, types and
 * accrual policies are added and changed. Operational tasks (limits, balance adjustments, held expiries)
 * stay here.
 */
export default async function LeaveAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('leave')) return <Forbidden reason="leave is not enabled for this department" />;
  const d = check(ctx, 'leave.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => {
    const banks = await loadBanks(tx);
    const types = await loadTypes(tx);
    const versions = await loadPolicyVersions(tx, banks);
    const reviews = await loadPendingExpiryReviews(tx);
    const members = await tx<{ id: string; label: string }[]>`
      select id, last_name || ', ' || first_name as label from members where status <> 'separated' order by last_name, first_name limit 2000`;
    const entries = await tx<Entry[]>`
      select l.id::text, l.effective_date::text as when, m.last_name || ', ' || m.first_name as member, b.label as bank, l.kind,
             l.hours::float8 as hours, l.note
      from leave_ledger l join members m on m.id = l.member_id join leave_banks b on b.id = l.bank_id
      order by l.id desc limit 25`;
    const limits = await tx<Limit[]>`
      select l.id, l.label, l.max_concurrent as max, ou.name as unit, sh.label as shift, lt.label as type, lower(l.effective)::text as from,
             l.archived_at is not null as archived
      from leave_limits l left join org_units ou on ou.id = l.org_unit_id left join shifts sh on sh.id = l.shift_id
      left join leave_types lt on lt.id = l.leave_type_id order by l.archived_at nulls first, l.label`;
    const units = await tx<{ id: string; label: string }[]>`select id, name as label from org_units order by name`;
    const shifts = await tx<{ id: string; label: string }[]>`select id, label from shifts order by label`;
    return { banks, types, versions, reviews, limits: [...limits], units: [...units], shifts: [...shifts], members: [...members], entries: [...entries] };
  });
  const active = data.banks.filter((b) => !b.archived);
  const bankOptions = active.map((b) => ({ id: b.id, label: b.label }));
  const hours = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n * 100) / 100} h`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Leave</h1>
        <Link className="inline-flex min-h-11 items-center rounded-md bg-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90" href={SETUP}>Set up leave step by step</Link>
      </div>

      <Card title="Leave banks">
        <ul aria-label="Leave banks" className="mb-3 space-y-2">
          {data.banks.length === 0 && <li className="text-sm text-muted">No leave banks yet.</li>}
          {data.banks.map((b) => (
            <li key={b.id}>
              <span className="font-medium">{b.label}</span> <code className="text-sm text-muted">{b.key}</code>
              {b.archived && <span className="ml-2 text-sm text-muted">(archived)</span>}
              <details><summary className="cursor-pointer text-sm underline">Manage {b.label}</summary><ArchiveBankForm id={b.id} label={b.label} archived={b.archived} /></details>
            </li>
          ))}
        </ul>
        <Link className={linkClass} href={SETUP}>Add or change leave banks</Link>
      </Card>

      <Card title="Leave types">
        <ul aria-label="Leave types" className="mb-3 space-y-2">
          {data.types.length === 0 && <li className="text-sm text-muted">No leave types yet.</li>}
          {data.types.map((t) => {
            const limit = describeUseLimit({ count: t.use_limit_count, period: t.use_limit_period, minHours: t.min_hours_per_use });
            return (
              <li key={t.id}>
                <span className="font-medium">{t.label}</span>
                <span className="text-sm text-muted"> · {t.bank_label ? `draws from ${t.bank_label}` : 'no balance'}{t.lead_time_days > 0 ? ` · ${t.lead_time_days} days notice` : ''}{t.requires_documentation ? ' · documentation required' : ''}{t.audience === 'officer' ? ' · officers and admin only' : ''}{limit ? ` · ${limit}` : ''}</span>
                {t.archived && <span className="ml-2 text-sm text-muted">(archived)</span>}
                <details><summary className="cursor-pointer text-sm underline">Manage {t.label}</summary><ArchiveTypeForm id={t.id} label={t.label} archived={t.archived} /></details>
              </li>
            );
          })}
        </ul>
        <Link className={linkClass} href={SETUP}>Add or change leave types</Link>
      </Card>

      <section aria-labelledby="policies-heading" className="space-y-3">
        <h2 id="policies-heading" className="text-lg font-semibold">Accrual policies</h2>
        <p className="text-sm text-muted">
          Policies from your department template are <strong>starter values</strong>: edit them to match your agreement, preview a member’s year, then approve. Nothing accrues until a policy is approved.
        </p>
        <ul aria-label="Accrual policies" className="space-y-3">
          {active.map((b) => {
            const versions = data.versions[b.key] ?? [];
            const current = versions.find((v) => v.status === 'approved' && v.toDate === null);
            return (
              <li key={b.id} className="rounded-lg border border-line bg-surface p-3">
                <span className="font-medium">{b.label}</span>
                <p data-testid={`policy-status-${b.key}`} className="text-sm">{policyStatus(versions)}</p>
                {current && (
                  <details className="text-sm">
                    <summary className="cursor-pointer underline">What the approved {b.label} policy does</summary>
                    <ul className="mt-2 list-disc pl-5">{describeAccrualPolicy(current.payload).map((line) => <li key={line}>{line}</li>)}</ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
        <Link className={linkClass} href={SETUP}>Edit, preview and approve accrual policies</Link>
      </section>

      {data.reviews.length > 0 && (
        <Card title="Hours waiting to expire">
          <p className="mb-3 text-sm text-muted">These hours reached the age limit in a policy that needs a leave manager’s decision. Expire them, or keep them with a reason.</p>
          <ul aria-label="Hours waiting to expire" className="space-y-3">
            {data.reviews.map((r) => (
              <li key={r.id} className="rounded-lg border border-line p-3 text-sm">
                <span className="font-medium">{r.member}</span> · {r.bank} · <strong>{r.hours} h</strong> · reached the limit {r.due}
                <ExpiryDecisionForms id={r.id} who={r.member} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Leave limits">
        <p className="mb-3 text-sm text-muted">
          Cap how many members can be on approved leave on the same day. Members can still request; approving a request that goes over a limit
          needs a leave manager to override it with a reason.
        </p>
        <ul aria-label="Leave limits" className="mb-4 space-y-2">
          {data.limits.length === 0 && <li className="text-sm text-muted">No limits yet.</li>}
          {data.limits.map((l) => (
            <li key={l.id}>
              <span className="font-medium">{l.label}</span>
              <span className="text-sm text-muted"> · at most {l.max} · {l.unit ?? 'whole department'}{l.shift ? ` · ${l.shift} shift` : ''} · {l.type ?? 'any leave type'} · from {l.from}</span>
              {l.archived && <span className="ml-2 text-sm text-muted">(archived)</span>}
              <details><summary className="cursor-pointer text-sm underline">Manage {l.label}</summary><ArchiveLimitForm id={l.id} label={l.label} archived={l.archived} /></details>
            </li>
          ))}
        </ul>
        <AddLimitForm units={data.units} shifts={data.shifts} types={data.types.filter((t) => !t.archived).map((t) => ({ id: t.id, label: t.label }))} today={localDateOf(new Date(), ctx.tenant.timezone)} />
      </Card>

      <Card title="Adjust a balance">
        <p className="mb-3 text-sm text-muted">Opening balances, corrections, or comp time earned outside SomaOS. Every change is recorded with your note.</p>
        <AdjustForm members={data.members} banks={bankOptions} />
      </Card>

      <section aria-labelledby="ledger-heading">
        <h2 id="ledger-heading" className="mb-3 text-lg font-semibold">Recent balance changes</h2>
        <ul aria-label="Recent balance changes" className="space-y-2">
          {data.entries.map((e) => (
            <li key={e.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
              <span className="font-medium">{e.member}</span> · {e.bank} · {e.kind} · <strong>{hours(e.hours)}</strong> · {e.when}
              {e.note && <span className="block text-muted">{e.note}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
