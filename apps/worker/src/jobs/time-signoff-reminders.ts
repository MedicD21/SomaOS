import type postgres from 'postgres';
import { accrualPeriods, addDays, localDateOf, type IsoDate } from '@soma/schedule-engine';
import { payRulesSchema } from '@soma/validators';
import { nextScanTime } from './credential-expiry-scan';

export const TIME_SIGNOFF_REMINDER_KIND = 'time-signoff-reminders';

/** How far back to look for pay periods whose sheets are still being chased. */
const LOOKBACK_DAYS = 35;

/** Inserts a pending time sign-off reminder job at `runAfter` unless one is already pending. */
export async function ensureTimeSignoffReminderJob(sql: postgres.Sql, runAfter: Date): Promise<void> {
  await sql`insert into jobs (kind, payload, run_after)
            select ${TIME_SIGNOFF_REMINDER_KIND}, '{}'::jsonb, ${runAfter}
            where not exists (select 1 from jobs where kind = ${TIME_SIGNOFF_REMINDER_KIND} and status = 'pending')`;
}

/**
 * Pay periods whose last day falls within the lookback window ending today, from the pay-period definition in
 * the department's approved default pay rules. Pure; exported for tests.
 */
export function periodsToChase(payPeriod: Parameters<typeof accrualPeriods>[0], today: IsoDate): { start: IsoDate; endExclusive: IsoDate }[] {
  return accrualPeriods(payPeriod, addDays(today, -LOOKBACK_DAYS - 31), addDays(today, 1)).filter((p) => {
    const last = addDays(p.endExclusive, -1);
    return last <= today && last >= addDays(today, -LOOKBACK_DAYS);
  });
}

/**
 * For every department with the pay module and reminders on: works out the recently ended pay periods from the
 * approved default pay rules and asks the database to remind members who have not signed. The database logs each
 * reminder, so a rerun sends nothing new; closed periods and signed sheets are skipped there. Reschedules itself.
 */
export async function sendTimeSignoffReminders(sql: postgres.Sql, now: Date): Promise<{ sent: number }> {
  let sent = 0;
  const tenants = await sql<{ id: string; timezone: string }[]>`
    select t.id, t.timezone from tenants t join tenant_settings s on s.tenant_id = t.id
    where t.status = 'active' and 'pay' = any(s.enabled_modules)
      and exists (select 1 from time_signoff_policies p where p.tenant_id = t.id)`;
  for (const t of tenants) {
    const today = localDateOf(now, t.timezone);
    const [rules] = await sql<{ payload: unknown }[]>`
      select c.payload from config_versions c
      where c.tenant_id = ${t.id} and c.kind = 'pay.rules' and c.key = 'default' and c.status = 'approved'
        and c.effective @> ${now}::timestamptz
      limit 1`;
    const parsed = payRulesSchema.safeParse(rules?.payload);
    if (!parsed.success) continue;
    for (const p of periodsToChase(parsed.data.payPeriod, today)) {
      const [r] = await sql<{ n: number }[]>`select app.send_time_signoff_reminders(${t.id}, ${p.start}::date, ${p.endExclusive}::date) as n`;
      sent += r?.n ?? 0;
    }
  }
  await ensureTimeSignoffReminderJob(sql, nextScanTime(now));
  return { sent };
}
