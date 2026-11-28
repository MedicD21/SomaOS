import 'server-only';
import type { Tx } from '@/server/db';
import { ActionError } from '@/server/errors';
import { calculatePayPeriod, type Period } from './load';

export type CompCredit = { memberId: string; name: string; bankKey: string; hours: number; kind?: 'earn' | 'payout' | 'expire'; requestId?: string };

/**
 * Comp bank postings the pay engine says closing makes: comp earned, approved payouts paid, and comp
 * hours past their use-by date. All hours are positive; the kind decides the sign in the ledger.
 */
export function compCredits(rows: Awaited<ReturnType<typeof calculatePayPeriod>>['rows']): CompCredit[] {
  return rows.flatMap((r): CompCredit[] => {
    const c = r.result?.comp;
    if (!c?.bankKey) return [];
    const base = { memberId: r.memberId, name: r.name, bankKey: c.bankKey };
    return [
      ...(c.hours > 0 ? [{ ...base, hours: c.hours, kind: 'earn' as const }] : []),
      ...(c.payouts ?? []).map((p) => ({ ...base, hours: p.hours, kind: 'payout' as const, requestId: p.id })),
      ...((c.expired ?? 0) > 0 ? [{ ...base, hours: c.expired!, kind: 'expire' as const }] : []),
    ];
  });
}

/**
 * Closes a pay period: recalculates it, refuses when any member could not be calculated (nothing is
 * guessed), freezes the numbers and credits comp time to the leave ledger, all in one database call.
 */
export async function closePayPeriod(tx: Tx, period: Period): Promise<{ id: string; credits: CompCredit[] }> {
  const live = await calculatePayPeriod(tx, period);
  const problems = live.rows.filter((r) => r.problem);
  if (problems.length > 0) {
    const first = problems[0]!;
    throw new ActionError(
      `Cannot close: ${problems.length} member${problems.length === 1 ? '' : 's'} could not be calculated (${first.name}: ${first.problem}) Fix this first.`,
    );
  }
  const credits = compCredits(live.rows);
  const snapshot = { period: live.period, rows: live.rows };
  const comp = credits.map((c) => ({ member_id: c.memberId, bank_key: c.bankKey, hours: c.hours, kind: c.kind ?? 'earn', request_id: c.requestId ?? null }));
  const [row] = await tx<{ id: string }[]>`
    select app.close_pay_period(${period.start}::date, ${period.endExclusive}::date, ${tx.json(snapshot as never)}, ${tx.json(comp as never)}) as id`;
  return { id: row!.id, credits };
}

export async function reopenPayPeriod(tx: Tx, closeId: string, reason: string): Promise<void> {
  await tx`select app.reopen_pay_period(${closeId}, ${reason})`;
}
