import 'server-only';
import { WIZARDS, type WizardKey } from '@/components/wizard/registry';
import type { SavedProgress, WizardData } from '@/components/wizard/types';
import type { RequestContext } from './context';
import { hasAny, withCtxDb } from './context';
import type { Tx } from './db';

type Row = { step_key: string; completed_steps: string[]; data: WizardData; completed_at: Date | null };

/**
 * The caller's open progress for a wizard (RLS: same department, holds the wizard's permission,
 * and a personal draft only for its author). Null when there is none or the caller may not see it.
 */
export async function loadWizardProgress(ctx: RequestContext, key: WizardKey, subjectId: string | null = null): Promise<SavedProgress> {
  const meta = WIZARDS[key];
  if (!hasAny(ctx, meta.permission)) return null;
  const personal = meta.progress === 'personal';
  const [row] = await withCtxDb(ctx, (tx) => tx<Row[]>`
    select step_key, completed_steps, data, completed_at from setup_progress
    where wizard_key = ${key} and permission = ${meta.permission}
      and subject_id is not distinct from ${subjectId}::uuid
      and ${personal ? tx`user_id = auth.uid()` : tx`user_id is null`}
      and completed_at is null and discarded_at is null
    limit 1`);
  return row ? { step: row.step_key, completed: row.completed_steps, data: row.data } : null;
}

export type WizardStatus = { status: 'not_started' | 'in_progress' | 'done'; completedSteps: number; updatedAt: Date | null };

/** Latest department-wide progress per wizard key, for the setup hub (personal drafts are not counted). */
export async function loadWizardStatuses(tx: Tx): Promise<Map<string, WizardStatus>> {
  const rows = await tx<{ wizard_key: string; completed_steps: string[]; completed_at: Date | null; updated_at: Date }[]>`
    select distinct on (wizard_key) wizard_key, completed_steps, completed_at, updated_at
    from setup_progress
    where user_id is null and discarded_at is null
    order by wizard_key, (completed_at is null) desc, updated_at desc`;
  return new Map(
    rows.map((r) => [
      r.wizard_key,
      { status: r.completed_at ? 'done' : 'in_progress', completedSteps: r.completed_steps.length, updatedAt: r.updated_at },
    ]),
  );
}
