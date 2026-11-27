import 'server-only';
import { TRADE_RULES_OFF, tradeRulesSchema, type TradeRules } from '@soma/validators';
import type { Tx } from '../db';

/** The department's trade rules (all off until saved). Every member may read them (RLS). */
export async function loadTradeRules(tx: Tx): Promise<TradeRules> {
  const [row] = await tx<{ doc: unknown }[]>`select app.trade_rules_doc() as doc`;
  const parsed = tradeRulesSchema.safeParse(row?.doc);
  return parsed.success ? parsed.data : TRADE_RULES_OFF;
}

/**
 * Pay-rules integration point: whether hours worked on a trade count toward overtime. Apply it with
 * `withTradeOvertimeFlag(rules, flag)` from @soma/schedule-engine before computing pay.
 */
export async function tradeHoursCountTowardOvertime(tx: Tx): Promise<boolean> {
  return (await loadTradeRules(tx)).tradeHoursCountTowardOvertime;
}

export type TradeRuleLine = { rule: string; severity: 'block' | 'warn' | 'info'; ok: boolean; message: string };
export type TradePreview = { allowed: boolean; lines: TradeRuleLine[]; problem: string | null };

/** The member's scheduled shift (not a Kelly day) that starts on a local date; null when none. */
async function shiftOn(tx: Tx, memberId: string, date: string, tz: string): Promise<{ id: string; type: string } | null> {
  const [row] = await tx<{ id: string; type: string }[]>`
    select a.id, a.type from shift_assignments a
    where a.member_id = ${memberId} and a.status = 'scheduled' and a.type <> 'kelly' and a.seat_id is not null
      and (lower(a.during) at time zone ${tz})::date = ${date}::date
    order by lower(a.during) limit 1`;
  return row ?? null;
}

/**
 * "Member A wants to trade their shift on dateA with member B, paid back with B's shift on dateB: allowed, and why?"
 * Evaluated by the database's own rule check with the given (draft) rules, so the answer is what enforcement
 * would say. Writes nothing.
 */
export async function previewTrade(
  tx: Tx,
  rules: TradeRules,
  input: { memberA: string; memberB: string; dateA: string; dateB: string; names: { a: string; b: string } },
  tz: string,
): Promise<TradePreview> {
  const [a, b] = [await shiftOn(tx, input.memberA, input.dateA, tz), await shiftOn(tx, input.memberB, input.dateB, tz)];
  if (!a) return { allowed: false, lines: [], problem: `${input.names.a} has no scheduled shift starting on ${input.dateA}.` };
  if (!b) return { allowed: false, lines: [], problem: `${input.names.b} has no scheduled shift starting on ${input.dateB} to pay the trade back with.` };
  const rows = await tx<TradeRuleLine[]>`
    select rule, severity, ok, message from app.preview_trade_rules(${a.id}, ${b.id}, ${tx.json(rules as never)}) order by seq`;
  const lines = [...rows];
  return { allowed: !lines.some((l) => l.severity === 'block' && !l.ok), lines, problem: null };
}
