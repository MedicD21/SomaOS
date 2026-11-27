'use server';
import { recordTradeNoShowSchema, tradePreviewSchema, tradeRulesSchema, voidTradeNoShowSchema } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { friendlyDbError, runAdmin, runScoped, zodFieldErrors } from '@/server/actions';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { previewTrade, type TradePreview } from '@/server/scheduling/trade-rules';

/** Save the department's trade rules (form field `rules`: the TradeRules document as JSON). */
export async function saveTradeRules(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get('rules') ?? ''));
  } catch {
    return { ok: false, message: 'The rules could not be read. Start the wizard again.' };
  }
  const parsed = tradeRulesSchema.safeParse(raw);
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  return runAdmin('scheduling.config.manage', form, async (tx) => {
    await tx`select app.save_trade_rules(${tx.json(parsed.data as never)})`;
    return 'Trade rules saved. They apply to trades requested or accepted from now on.';
  });
}

/** Live preview for the rules wizard: draft rules, two members, two dates. Writes nothing. */
export async function previewTradeRules(
  rules: unknown,
  input: { memberA: string; memberB: string; dateA: string; dateB: string },
): Promise<TradePreview & { error?: string; fieldErrors?: Record<string, string> }> {
  const ctx = await getRequestContext();
  const d = check(ctx, 'scheduling.config.manage');
  if (!d.allowed) return { allowed: false, lines: [], problem: null, error: `Not allowed: ${d.reason}` };
  const r = tradeRulesSchema.safeParse(rules);
  if (!r.success) return { allowed: false, lines: [], problem: null, error: 'Fix the earlier steps first; some rules are incomplete.' };
  const i = tradePreviewSchema.safeParse(input);
  if (!i.success) return { allowed: false, lines: [], problem: null, fieldErrors: zodFieldErrors(i.error.issues).fieldErrors };
  try {
    return await withCtxDb(ctx, async (tx) => {
      const names = await tx<{ id: string; name: string }[]>`
        select id, first_name || ' ' || last_name as name from members where id in (${i.data.memberA}, ${i.data.memberB})`;
      const name = (id: string) => names.find((n) => n.id === id)?.name ?? 'That member';
      return previewTrade(tx, r.data, { ...i.data, names: { a: name(i.data.memberA), b: name(i.data.memberB) } }, ctx.tenant.timezone);
    });
  } catch (e) {
    return { allowed: false, lines: [], problem: null, error: friendlyDbError(e) };
  }
}

/** An officer records that the member due to work a traded shift did not show. */
export async function recordTradeNoShow(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = recordTradeNoShowSchema.safeParse({ tradeId: form.get('tradeId'), assignmentId: form.get('assignmentId'), note: form.get('note') ?? '' });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['scheduling.roster.edit'], async (tx) => {
    await tx`select app.record_trade_no_show(${v.tradeId}, ${v.assignmentId}, ${v.note})`;
    return 'No-show recorded.';
  });
}

export async function voidTradeNoShow(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = voidTradeNoShowSchema.safeParse({ id: form.get('id'), reason: form.get('reason') ?? '' });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['scheduling.roster.edit'], async (tx) => {
    await tx`select app.void_trade_no_show(${v.id}, ${v.reason})`;
    return 'No-show voided; any leave charged was given back.';
  });
}
