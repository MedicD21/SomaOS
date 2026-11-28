import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { TIME_SIGNOFF_REMINDER_KIND, periodsToChase, sendTimeSignoffReminders } from '../../src/jobs/time-signoff-reminders';

const sql = postgres(process.env.SOMA_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', { onnotice: () => undefined });

afterAll(async () => {
  // Append-only tables block deleting the department; it is cleared by the next database reset.
  await sql.end();
});

describe('periodsToChase', () => {
  it('returns recently ended 14-day periods only', () => {
    const p = periodsToChase({ kind: 'fixed_days', days: 14, anchor: '2026-01-03' }, '2026-02-01');
    // Ended Jan 2, Jan 16 and Jan 30 (all within 35 days); the period starting Jan 31 is still open.
    expect(p.map((x) => x.start)).toEqual(['2025-12-20', '2026-01-03', '2026-01-17']);
  });
});

describe('sendTimeSignoffReminders', () => {
  it('reminds a member with unsigned time once, and keeps exactly one job scheduled', async () => {
    const slug = `signoff-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const [t] = await sql`insert into tenants (name, slug, timezone, department_type)
                          values ('Signoff Test', ${slug}, 'America/Chicago', 'career') returning id`;
    const tenant = t!.id as string;
    await sql`insert into tenant_settings (tenant_id, enabled_modules) values (${tenant}, '{pay}')
              on conflict (tenant_id) do update set enabled_modules = '{pay}'`;
    const [m] = await sql`insert into members (tenant_id, first_name, last_name, employment_type) values (${tenant}, 'Pat', 'Signer', 'career_full_time') returning id`;
    // A 14-day pay period that ended yesterday (in UTC terms; the department is behind UTC, so it is safely past).
    const now = new Date('2026-04-15T18:00:00Z');
    await sql`insert into config_versions (tenant_id, kind, key, version, status, effective, payload)
              values (${tenant}, 'pay.rules', 'default', 1, 'approved', tstzrange('2026-01-01 00:00 America/Chicago'::timestamptz, null),
                      ${sql.json({
                        payPeriod: { kind: 'fixed_days', days: 14, anchor: '2026-04-01' },
                        workPeriod: { days: 28, anchor: '2026-01-01', threshold: 212, multiplier: 1.5, code: 'ot' },
                        overtimeCombination: 'highest',
                        assignments: Object.fromEntries(['regular', 'overtime', 'trade', 'holdover', 'callback', 'acting', 'training', 'detail']
                          .map((k) => [k, { code: 'reg', multiplier: 1 }])),
                        compTime: { mode: 'never', multiplier: 1.5, bankKey: 'comp_time' },
                      })})`;
    await sql`insert into time_entries (tenant_id, member_id, work_date, hours, type, reason) values (${tenant}, ${m!.id}, '2026-04-05', 3, 'holdover', 'Late call at shift change')`;
    await sql`insert into time_signoff_policies (tenant_id, version, attestation, deadline_days, reminders_enabled, reminder_every_days, close_mode, close_requires)
              values (${tenant}, 1, 'I certify that these time records are true.', 3, true, 2, 'warn', 'signed')`;
    await sql`delete from jobs where kind = ${TIME_SIGNOFF_REMINDER_KIND}`;

    const first = await sendTimeSignoffReminders(sql, now);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    const notes = await sql`select title from notifications where tenant_id = ${tenant} and member_id = ${m!.id} and kind = 'timesheet'`;
    expect(notes.length).toBe(1);
    expect((await sendTimeSignoffReminders(sql, now)).sent).toBe(0);
    expect((await sql`select 1 from jobs where kind = ${TIME_SIGNOFF_REMINDER_KIND} and status = 'pending'`).length).toBe(1);
  });
});
