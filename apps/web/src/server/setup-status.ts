import 'server-only';
import type { AdminSection } from '@/lib/admin-registry';
import type { RequestContext } from './context';
import { withCtxDb } from './context';
import type { Tx } from './db';
import { loadWizardStatuses, type WizardStatus } from './wizard-progress';

/**
 * Setup status for the setup hub (/admin): not started, in progress or done, per admin item.
 *
 * An item with a `wizard` takes its status from that wizard's progress (setup_progress) when the wizard
 * has been started. Otherwise a probe below looks at the data: "is anything configured yet?". Items
 * without a probe show no status (optional sections such as Custom fields or the audit log).
 *
 * To add a probe for a new admin page, add an entry keyed by its href. Probes run as the signed-in
 * user (RLS applies), must be cheap (count / exists) and should never throw; a failing probe shows no status.
 */
export type SetupStatus = 'not_started' | 'in_progress' | 'done';
type Probe = (tx: Tx) => Promise<SetupStatus>;

const exists = async (q: Promise<{ n: number }[]>): Promise<SetupStatus> => ((await q)[0]?.n ?? 0) > 0 ? 'done' : 'not_started';

/** Draft only = in progress; an approved version = done. */
const config = async (tx: Tx, kind: string): Promise<SetupStatus> => {
  const [r] = await tx<{ approved: number; drafts: number }[]>`
    select count(*) filter (where status = 'approved')::int as approved, count(*) filter (where status = 'draft')::int as drafts
    from config_versions where kind = ${kind}`;
  return r!.approved > 0 ? 'done' : r!.drafts > 0 ? 'in_progress' : 'not_started';
};

export const SETUP_PROBES: Record<string, Probe> = {
  // Wizard progress (setup_progress) decides once the wizard has been started.
  '/admin/setup': async () => 'not_started',
  '/admin/org': (tx) => exists(tx`select count(*)::int as n from org_units where status = 'active'`),
  '/admin/ranks': (tx) => exists(tx`select count(*)::int as n from ranks`),
  '/admin/shifts': (tx) => exists(tx`select count(*)::int as n from shifts`),
  // The admin running setup is usually the only member at first.
  '/admin/members': (tx) => exists(tx`select (count(*) > 1)::int as n from members`),
  '/admin/roles': (tx) => exists(tx`select count(*)::int as n from roles`),
  '/admin/scheduling/patterns': (tx) => config(tx, 'schedule.pattern'),
  '/admin/scheduling/seats': (tx) => exists(tx`select count(*)::int as n from seats where status = 'active'`),
  '/admin/scheduling/staffing': (tx) => config(tx, 'staffing.rules'),
  '/admin/scheduling/credential-types': (tx) => exists(tx`select count(*)::int as n from credential_types where status = 'active'`),
  '/admin/scheduling/trades': (tx) => exists(tx`select count(*)::int as n from trade_rules`),
  '/admin/leave': (tx) => config(tx, 'leave.accrual'),
  '/admin/pay': (tx) => config(tx, 'pay.rules'),
  '/admin/time-signoff': (tx) => exists(tx`select count(*)::int as n from time_signoff_policies`),
  '/admin/training': (tx) => exists(tx`select count(*)::int as n from training_courses`),
  '/admin/form-definitions': (tx) => exists(tx`select count(*)::int as n from form_definitions`),
  '/admin/assets': (tx) => exists(tx`select count(*)::int as n from asset_types`),
  '/admin/checklists': (tx) => exists(tx`select count(*)::int as n from checklist_templates`),
  '/admin/inventory': (tx) => exists(tx`select count(*)::int as n from items`),
  '/admin/custody': (tx) => exists(tx`select count(*)::int as n from cs_items`),
  '/admin/scheduling/setup': (tx) => exists(tx`select count(*)::int as n from schedule_settings`),
  '/admin/documents': (tx) => exists(tx`select count(*)::int as n from document_folders where archived_at is null`),
  '/admin/sogs': (tx) => exists(tx`select count(*)::int as n from documents where kind in ('sog', 'policy') and archived_at is null`),
};

export type ItemStatus = { status: SetupStatus | null; detail: string | null };

/** Status of every visible item, keyed by href. */
export async function loadSetupStatus(ctx: RequestContext, sections: AdminSection[]): Promise<Map<string, ItemStatus>> {
  const items = sections.flatMap((s) => s.items);
  return withCtxDb(ctx, async (tx) => {
    const wizards = await loadWizardStatuses(tx);
    const out = new Map<string, ItemStatus>();
    for (const i of items) {
      const w: WizardStatus | undefined = i.wizard ? wizards.get(i.wizard) : undefined;
      if (w) {
        const n = w.completedSteps;
        out.set(i.href, { status: w.status, detail: w.status === 'in_progress' ? `${n} step${n === 1 ? '' : 's'} done` : null });
        continue;
      }
      const probe = SETUP_PROBES[i.href];
      if (!probe) {
        out.set(i.href, { status: null, detail: null });
        continue;
      }
      try {
        // A savepoint keeps one failing probe (e.g. a table the caller cannot read) from aborting the rest.
        out.set(i.href, { status: await tx.savepoint((sp) => probe(sp as unknown as Tx)), detail: null });
      } catch {
        out.set(i.href, { status: null, detail: null });
      }
    }
    return out;
  });
}
