import 'server-only';
import { revalidatePath } from 'next/cache';
import type { Permission } from '@soma/auth';
import { addDays, type IsoDate } from '@soma/schedule-engine';
import type { ActionResult } from './actions';
import { friendlyDbError } from './actions';
import type { RequestContext } from './context';
import { getRequestContext, hasAny, withCtxDb } from './context';
import type { Tx } from './db';
import { ActionError } from './errors';
import { payPeriodFor, type Period } from './pay/load';

/**
 * Pay-period time sign-off (migration 20261128000800_time_signoff.sql). Members review and sign their own
 * records; a configurable chain approves; payroll sees a status board and close warns or blocks. Every write
 * goes through the SQL functions, which check scope again.
 */

export type SignoffStep = { label: string; scope: 'covering' | 'department' };

export type SignoffPolicy = {
  id: string;
  version: number;
  attestation: string;
  steps: SignoffStep[];
  deadlineDays: number;
  remindersEnabled: boolean;
  reminderEveryDays: number;
  closeMode: 'off' | 'warn' | 'block';
  closeRequires: 'signed' | 'approved';
  createdAt: string;
};

export type SheetRecord = {
  key: string;
  kind: 'shift' | 'leave' | 'time_entry';
  workDate: string;
  startsAt: string | null;
  endsAt: string | null;
  unit: string | null;
  position: string | null;
  code: string;
  codeLabel: string;
  category: 'worked' | 'time_off';
  hours: number;
};

export type SheetLine = { key: string; verified: boolean; hours?: number; note?: string };

export type SheetStatus = 'not_signed' | 'pending' | 'returned' | 'approved';

export type SheetDecision = {
  step: number;
  stepLabel: string;
  action: 'approve' | 'return' | 'correct';
  comment: string | null;
  by: string | null;
  at: string;
  corrections: { key: string; hours: number; note: string }[];
};

export type Submission = {
  id: string;
  seq: number;
  signedAt: string;
  signedName: string;
  attestation: string;
  steps: SignoffStep[];
  records: SheetRecord[];
  lines: SheetLine[];
  proposedChanges: number;
  decisions: SheetDecision[];
};

/** The policy in force (newest version), or null when time sign-off is not set up. */
export async function loadSignoffPolicy(tx: Tx): Promise<SignoffPolicy | null> {
  const [p] = await tx<{
    id: string; version: number; attestation: string; approval_steps: SignoffStep[]; deadline_days: number;
    reminders_enabled: boolean; reminder_every_days: number; close_mode: SignoffPolicy['closeMode'];
    close_requires: SignoffPolicy['closeRequires']; created_at: string;
  }[]>`
    select id, version, attestation, approval_steps, deadline_days, reminders_enabled, reminder_every_days, close_mode,
           close_requires, created_at::text
    from time_signoff_policies where tenant_id = app.tenant_id() order by version desc limit 1`;
  if (!p) return null;
  return {
    id: p.id, version: p.version, attestation: p.attestation, steps: p.approval_steps, deadlineDays: p.deadline_days,
    remindersEnabled: p.reminders_enabled, reminderEveryDays: p.reminder_every_days, closeMode: p.close_mode,
    closeRequires: p.close_requires, createdAt: p.created_at,
  };
}

/** The pay period containing `date` for a member's employee group (null when no pay rules are approved). */
export async function memberPayPeriod(tx: Tx, memberId: string, date: IsoDate): Promise<Period | null> {
  const [g] = await tx<{ key: string }[]>`
    select coalesce(g.key, 'default') as key from members m left join employee_groups g on g.id = m.employee_group_id
    where m.id = ${memberId}`;
  return payPeriodFor(tx, date, g?.key ?? 'default');
}

/** The last `count` pay periods up to the one containing `date`, newest first. */
export async function recentPeriods(tx: Tx, memberId: string, date: IsoDate, count = 4): Promise<Period[]> {
  const out: Period[] = [];
  let cursor: IsoDate | null = date;
  while (cursor && out.length < count) {
    const p: Period | null = await memberPayPeriod(tx, memberId, cursor);
    if (!p) break;
    out.push(p);
    cursor = addDays(p.start, -1);
  }
  return out;
}

type RecordRow = {
  key: string; kind: SheetRecord['kind']; work_date: string; starts_at: string | null; ends_at: string | null;
  unit: string | null; position: string | null; code: string; code_label: string; category: SheetRecord['category']; hours: number;
};

/** A member's records for a period (the member, payroll or an approver who covers them). */
export async function loadSheetRecords(tx: Tx, memberId: string, period: Period): Promise<SheetRecord[]> {
  const rows = await tx<RecordRow[]>`
    select key, kind, work_date::text, starts_at::text, ends_at::text, unit, position, code, code_label, category, hours::float8 as hours
    from app.time_sheet_records(${memberId}, ${period.start}::date, ${period.endExclusive}::date)`;
  return rows.map((r) => ({
    key: r.key, kind: r.kind, workDate: r.work_date, startsAt: r.starts_at, endsAt: r.ends_at, unit: r.unit,
    position: r.position, code: r.code, codeLabel: r.code_label, category: r.category, hours: r.hours,
  }));
}

/** Records as stored in a submission snapshot (camelCase JSON written by app.sign_time_sheet). */
type SnapshotRecord = Omit<SheetRecord, 'hours'> & { hours: number | string };
const fromSnapshot = (r: SnapshotRecord): SheetRecord => ({ ...r, hours: Number(r.hours) });

export type SheetView = {
  status: SheetStatus;
  nextStep: string | null;
  returnComment: string | null;
  latest: Submission | null;
  previous: number;
};

/** Status and the latest submission (with its decisions and corrections) of one member's sheet. */
export async function loadSheet(tx: Tx, memberId: string, period: Period): Promise<SheetView> {
  const [st] = await tx<{ sheet_id: string; status: SheetStatus; next_step: string | null; return_comment: string | null; seq: number | null }[]>`
    select sheet_id, status, next_step, return_comment, seq from time_sheet_status
    where member_id = ${memberId} and period_start = ${period.start}::date and period_end = ${period.endExclusive}::date`;
  if (!st || st.seq === null) return { status: 'not_signed', nextStep: null, returnComment: null, latest: null, previous: 0 };
  const [s] = await tx<{
    id: string; seq: number; signed_at: string; signed_name: string; attestation: string; steps: SignoffStep[];
    records: SnapshotRecord[]; lines: SheetLine[]; proposed_changes: number;
  }[]>`
    select id, seq, signed_at::text, signed_name, attestation, steps, records, lines, proposed_changes
    from time_sheet_submissions where sheet_id = ${st.sheet_id} order by seq desc limit 1`;
  const decisions = await loadDecisions(tx, [s!.id]);
  return {
    status: st.status,
    nextStep: st.next_step,
    returnComment: st.return_comment,
    previous: s!.seq - 1,
    latest: {
      id: s!.id, seq: s!.seq, signedAt: s!.signed_at, signedName: s!.signed_name, attestation: s!.attestation,
      steps: s!.steps, records: s!.records.map(fromSnapshot), lines: s!.lines, proposedChanges: s!.proposed_changes,
      decisions: decisions.get(s!.id) ?? [],
    },
  };
}

async function loadDecisions(tx: Tx, submissionIds: string[]): Promise<Map<string, SheetDecision[]>> {
  if (submissionIds.length === 0) return new Map();
  const rows = await tx<{ id: string; submission_id: string; step: number; step_label: string; action: SheetDecision['action']; comment: string | null; by: string | null; at: string }[]>`
    select a.id, a.submission_id, a.step, a.step_label, a.action, a.comment, a.acted_at::text as at,
           (select m.first_name || ' ' || m.last_name from members m where m.id = a.actor_member_id) as by
    from time_sheet_actions a where a.submission_id = any(${submissionIds}) order by a.acted_at`;
  const corr = await tx<{ action_id: string; record_key: string; hours: number; note: string }[]>`
    select action_id, record_key, hours::float8 as hours, note from time_record_corrections
    where submission_id = any(${submissionIds}) order by created_at`;
  const out = new Map<string, SheetDecision[]>();
  for (const r of rows) {
    const list = out.get(r.submission_id) ?? [];
    list.push({
      step: r.step, stepLabel: r.step_label, action: r.action, comment: r.comment, by: r.by, at: r.at,
      corrections: corr.filter((c) => c.action_id === r.id).map((c) => ({ key: c.record_key, hours: c.hours, note: c.note })),
    });
    out.set(r.submission_id, list);
  }
  return out;
}

export type QueueItem = {
  submissionId: string;
  memberId: string;
  member: string;
  periodStart: string;
  periodEnd: string;
  nextStep: string;
  approvals: number;
  stepsTotal: number;
  signedAt: string;
  signedName: string;
  records: SheetRecord[];
  lines: SheetLine[];
  proposedChanges: number;
  decisions: SheetDecision[];
};

/** Sheets waiting for a step the caller may take now (bounded; the database decides who may act). */
export async function loadApprovalQueue(tx: Tx, limit = 50): Promise<QueueItem[]> {
  const rows = await tx<{
    submission_id: string; member_id: string; member: string; period_start: string; period_end: string; next_step: string;
    approvals: number; steps_total: number; signed_at: string; signed_name: string; records: SnapshotRecord[]; lines: SheetLine[]; proposed_changes: number;
  }[]>`
    select st.submission_id, st.member_id, m.last_name || ', ' || m.first_name as member, st.period_start::text,
           st.period_end::text, st.next_step, st.approvals, st.steps_total, st.signed_at::text, s.signed_name, s.records,
           s.lines, s.proposed_changes
    from time_sheet_status st
    join time_sheet_submissions s on s.id = st.submission_id
    join members m on m.id = st.member_id
    where st.status = 'pending' and app.time_sheet_decision_block(st.submission_id) is null
    order by st.period_start, m.last_name, m.first_name
    limit ${limit}`;
  const decisions = await loadDecisions(tx, rows.map((r) => r.submission_id));
  return rows.map((r) => ({
    submissionId: r.submission_id, memberId: r.member_id, member: r.member, periodStart: r.period_start, periodEnd: r.period_end,
    nextStep: r.next_step, approvals: r.approvals, stepsTotal: r.steps_total, signedAt: r.signed_at, signedName: r.signed_name,
    records: r.records.map(fromSnapshot), lines: r.lines, proposedChanges: r.proposed_changes,
    decisions: decisions.get(r.submission_id) ?? [],
  }));
}

export type BoardRow = {
  memberId: string;
  name: string;
  employeeNumber: string | null;
  records: number;
  hours: number;
  status: SheetStatus;
  approvals: number;
  stepsTotal: number;
  nextStep: string | null;
  signedAt: string | null;
  proposedChanges: number;
  returnComment: string | null;
};

/** Everyone with time in the period whom the caller may see, with where their sheet stands. */
export async function loadBoard(tx: Tx, period: Period): Promise<BoardRow[]> {
  const rows = await tx<{
    member_id: string; name: string; employee_number: string | null; records: number; hours: number; status: SheetStatus;
    approvals: number; steps_total: number; next_step: string | null; signed_at: string | null; proposed_changes: number; return_comment: string | null;
  }[]>`
    select member_id, name, employee_number, records, hours::float8 as hours, status, approvals, steps_total, next_step,
           signed_at::text, proposed_changes, return_comment
    from app.time_signoff_board(${period.start}::date, ${period.endExclusive}::date)`;
  return rows.map((r) => ({
    memberId: r.member_id, name: r.name, employeeNumber: r.employee_number, records: r.records, hours: r.hours, status: r.status,
    approvals: r.approvals, stepsTotal: r.steps_total, nextStep: r.next_step, signedAt: r.signed_at, proposedChanges: r.proposed_changes,
    returnComment: r.return_comment,
  }));
}

export type CloseCheck = {
  mode: 'off' | 'warn' | 'block';
  requires: 'signed' | 'approved';
  outstanding: { memberId: string; name: string; status: SheetStatus }[];
};

/** What the policy says about closing this period, and who is still outstanding. Needs pay.view. */
export async function loadCloseCheck(tx: Tx, period: Period): Promise<CloseCheck> {
  const policy = await loadSignoffPolicy(tx);
  if (!policy || policy.closeMode === 'off') return { mode: 'off', requires: policy?.closeRequires ?? 'signed', outstanding: [] };
  const rows = await tx<{ member_id: string; name: string; status: SheetStatus }[]>`
    select member_id, name, status from app.time_signoff_close_check(${period.start}::date, ${period.endExclusive}::date)`;
  return { mode: policy.closeMode, requires: policy.closeRequires, outstanding: rows.map((r) => ({ memberId: r.member_id, name: r.name, status: r.status })) };
}

export const STATUS_LABEL: Record<SheetStatus, string> = {
  not_signed: 'Not signed',
  pending: 'Signed, awaiting approval',
  returned: 'Returned to the member',
  approved: 'Approved',
};

/** Plain-English messages raised by the sign-off functions; anything else goes through the shared mapping. */
const SIGNOFF_MESSAGES =
  /^(Time sign-off|You can sign|You have already|Review every|Unknown time record|Enter (hours|corrected hours|at least one)|Explain (the different|why the time sheet|each correction)|Type your full name|That (time sheet|sign-off|pay period)|You already approved|Add an approval|Approval steps|The statement members sign|Choose approve|Keep the comment|Cannot close:|not allowed: (timesheet|you cannot approve|you cannot see|only members|pay\.manage))/;

export function signoffError(e: unknown): string {
  if (e instanceof ActionError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (SIGNOFF_MESSAGES.test(msg)) return msg.charAt(0).toUpperCase() + msg.slice(1);
  if (/time_sheets_no_overlap/.test(msg)) return 'That pay period overlaps another time sheet of yours.';
  return friendlyDbError(e);
}

/** Runs a sign-off write as the signed-in user when they hold any of `permissions`. */
export async function runSignoff(
  permissions: Permission[],
  fn: (tx: Tx, ctx: RequestContext) => Promise<string>,
): Promise<ActionResult> {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('pay')) return { ok: false, message: 'Pay is not enabled for this department.' };
  if (!permissions.some((p) => hasAny(ctx, p))) return { ok: false, message: 'Not allowed.' };
  try {
    const message = await withCtxDb(ctx, (tx) => fn(tx, ctx));
    revalidatePath('/', 'layout');
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: signoffError(e) };
  }
}

export const fmtHours = (n: number) => `${Math.round(n * 100) / 100} h`;

/** "Jan 4, 07:00" in the department's time zone. */
export function fmtLocal(ts: string | null, tz: string): string {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz });
}

export function fmtDay(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
