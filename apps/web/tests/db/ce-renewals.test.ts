import { afterAll, describe, expect, it } from 'vitest';
import { asUser, closeTestDb, withAdmin, type Tx } from '@soma/db/src/test-harness';
import { loadRenewals } from '@/server/training/ce';
import { loadTrainingSetup } from '@/server/training/setup';

afterAll(() => closeTestDb());

type Demo = { tenantId: string; adminId: string; memberUserId: string; rileyId: string };

async function demo(tx: Tx): Promise<Demo> {
  const [row] = await tx<Demo[]>`
    select t.id as "tenantId", a.id as "adminId", u.id as "memberUserId", m.id as "rileyId"
    from tenants t, auth.users a, auth.users u, members m
    where t.slug = 'demo-fire-rescue' and a.email = 'admin@soma.local' and u.email = 'member@soma.local'
      and m.user_id = u.id and m.tenant_id = t.id`;
  if (!row) throw new Error('Demo Fire Rescue is not seeded; run supabase db reset && pnpm db:seed');
  return row;
}

describe('CE renewals end to end (template examples, attendance, loaders)', () => {
  it('a completed EMS CE class lands in the member\'s example paramedic renewal, marked provisional', async () => {
    await withAdmin(async (tx) => {
      const d = await demo(tx);
      const [type] = await tx<{ id: string }[]>`select id from credential_types where tenant_id = ${d.tenantId} and key = 'paramedic'`;
      await tx`insert into member_credentials (tenant_id, member_id, type_id, issued_on, expires_on) values (${d.tenantId}, ${d.rileyId}, ${type!.id}, '2025-04-01', '2099-03-31')`;
      const [course] = await tx<{ id: string }[]>`select id from training_courses where tenant_id = ${d.tenantId} and key = 'ems_ce'`;
      const [s] = await tx<{ id: string }[]>`
        insert into training_sessions (tenant_id, course_id, title, starts_at, ends_at, duration_hours, status)
        values (${d.tenantId}, ${course!.id}, 'CE night', '2026-02-01T23:00:00Z', '2026-02-02T02:00:00Z', 3, 'completed') returning id`;
      const [e] = await tx<{ id: string }[]>`insert into training_enrollments (tenant_id, session_id, member_id, source) values (${d.tenantId}, ${s!.id}, ${d.rileyId}, 'added') returning id`;
      await tx`insert into training_attendance (tenant_id, enrollment_id, session_id, member_id, status, hours) values (${d.tenantId}, ${e!.id}, ${s!.id}, ${d.rileyId}, 'attended', 3)`;

      const mine = await asUser(tx, { sub: d.memberUserId, tenant_id: d.tenantId }, () => loadRenewals(tx, 'America/New_York', [d.rileyId]));
      const r = mine.renewals.find((x) => x.profile.key === 'example_paramedic_renewal');
      expect(r).toBeDefined();
      expect(r!.provisional).toBe(true);
      expect(r!.result.unverified).toBe(true);
      expect(r!.result.components.find((c) => c.key === 'national')!.earned).toBe(3);
      expect(r!.result.status).not.toBe('met');
      expect(mine.classes[0]).toMatchObject({ sessionTitle: 'CE night', hours: 3, instructorName: null });

      // The admin sees the setup overview data, with the example profiles unapproved and incomplete.
      const setup = await asUser(tx, { sub: d.adminId, tenant_id: d.tenantId }, () => loadTrainingSetup(tx, '2026-06-01'));
      const ex = setup.profiles.find((p) => p.key === 'example_paramedic_renewal')!;
      expect(ex).toMatchObject({ status: 'draft', isExample: true, complete: false });
      expect(setup.components.map((c) => c.key)).toEqual(expect.arrayContaining(['national', 'local', 'individual']));
      expect(setup.courseCredits.find((c) => c.lines.length > 0)?.lines[0]).toMatchObject({ component: 'national', profileKey: '' });
    });
  });
});
