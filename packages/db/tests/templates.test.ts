import { afterAll, describe, expect, it } from 'vitest';
import { can, toGrants } from '@soma/auth';
import type { MyGrantRow } from '@soma/auth';
import { TEMPLATES, applyTemplate } from '@soma/templates';
import { shiftPatternSchema } from '@soma/validators';
import { asUser, closeTestDb, createTestUser, withAdmin } from '../src/test-harness';
import { createTenant } from './helpers';

afterAll(closeTestDb);

describe('applyTemplate', () => {
  it('is idempotent and makes the first admin a department admin', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const admin = { userId: u, firstName: 'Dana', lastName: 'Chief' };
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);

      const counts = await tx`
        select (select count(*)::int from shifts where tenant_id = ${t}) as shifts,
               (select count(*)::int from ranks where tenant_id = ${t}) as ranks,
               (select count(*)::int from members where tenant_id = ${t}) as members,
               (select count(*)::int from role_grants where tenant_id = ${t}) as grants`;
      expect(counts[0]).toEqual({ shifts: 3, ranks: 9, members: 1, grants: 1 });

      await asUser(tx, { sub: u, tenant_id: t }, async () => {
        const rows = await tx<MyGrantRow[]>`select * from app.my_grants()`;
        const me = (await tx`select app.my_member_id() as id`)[0]!.id as string;
        expect(can(toGrants(rows), me, 'admin.roles.manage', {}, new Date()).allowed).toBe(true);
      });
    });
  });

  it('volunteer template has no shifts', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      await applyTemplate(tx, t, TEMPLATES.volunteer, { userId: u, firstName: 'V', lastName: 'Chief' });
      const n = await tx`select count(*)::int as n from shifts where tenant_id = ${t}`;
      expect(n[0]!.n).toBe(0);
    });
  });

  it('career template creates credential types and one approved schedule pattern; volunteer none', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const admin = { userId: u, firstName: 'Dana', lastName: 'Chief' };
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      const types = await tx`select key from credential_types where tenant_id = ${t} order by key`;
      expect(types.map((r) => r.key)).toEqual(['aemt', 'cpr', 'driver_operator', 'emr', 'emt', 'paramedic']);
      const cfg = await tx`
        select key, version, status, payload, lower(effective) = ('2026-01-01'::timestamp at time zone 'America/Chicago') as anchored,
               upper_inf(effective) as open_ended
        from config_versions where tenant_id = ${t} and kind = 'schedule.pattern'`;
      expect(cfg).toHaveLength(1);
      expect(cfg[0]).toMatchObject({ key: 'default', version: 1, status: 'approved', anchored: true, open_ended: true });
      expect(shiftPatternSchema.safeParse(cfg[0]!.payload).success).toBe(true);
      const mods = await tx`select enabled_modules from tenant_settings where tenant_id = ${t}`;
      expect(mods[0]!.enabled_modules).toContain('scheduling');
    });
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      await applyTemplate(tx, t, TEMPLATES.volunteer, { userId: u, firstName: 'V', lastName: 'Chief' });
      const n = await tx`select (select count(*)::int from credential_types where tenant_id = ${t}) as types,
                                (select count(*)::int from config_versions where tenant_id = ${t} and kind = 'schedule.pattern') as patterns`;
      expect(n[0]).toEqual({ types: 6, patterns: 0 });
    });
  });

  it('leave: creates banks, types and DRAFT policies, idempotently', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const admin = { userId: u, firstName: 'Lee', lastName: 'Chief' };
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      const [c] = await tx`
        select (select count(*)::int from leave_banks where tenant_id = ${t}) as banks,
               (select count(*)::int from leave_types where tenant_id = ${t}) as types,
               (select count(*)::int from leave_types where tenant_id = ${t} and bank_id is null) as no_bank,
               (select count(*)::int from config_versions where tenant_id = ${t} and kind = 'leave.accrual') as policies,
               (select count(*)::int from config_versions where tenant_id = ${t} and kind = 'leave.accrual' and status <> 'draft') as not_draft`;
      expect(c).toEqual({ banks: 4, types: 7, no_bank: 3, policies: 4, not_draft: 0 });
      const [v] = await tx`select count(*)::int as n from leave_banks b where b.tenant_id = ${t} and exists
        (select 1 from leave_types lt where lt.bank_id = b.id)`;
      expect(v!.n).toBe(4);
    });
  });

  it('leave: carries each type\'s audience, defaulting to member', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const base = TEMPLATES['career-3-platoon'];
      const types = base.leave.types.map((lt) => (lt.key === 'military' ? { ...lt, audience: 'officer' as const } : lt));
      await applyTemplate(tx, t, { ...base, leave: { ...base.leave, types } }, { userId: u, firstName: 'Ana', lastName: 'Chief' });
      const rows = await tx<{ key: string; audience: string }[]>`
        select key, audience from leave_types where tenant_id = ${t} and audience <> 'member'`;
      expect([...rows]).toEqual([{ key: 'military', audience: 'officer' }]);
    });
  });

  it('pay: creates codes, a group and DRAFT rules, idempotently', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const admin = { userId: u, firstName: 'Pat', lastName: 'Chief' };
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      const [c] = await tx`
        select (select count(*)::int from pay_codes where tenant_id = ${t}) as codes,
               (select count(*)::int from pay_codes where tenant_id = ${t} and kind = 'leave') as leave_codes,
               (select count(*)::int from employee_groups where tenant_id = ${t}) as groups,
               (select count(*)::int from config_versions where tenant_id = ${t} and kind = 'pay.rules') as rules,
               (select count(*)::int from config_versions where tenant_id = ${t} and kind = 'pay.rules' and status <> 'draft') as not_draft`;
      expect(c).toEqual({ codes: 12, leave_codes: 7, groups: 1, rules: 1, not_draft: 0 });
    });
  });

  it('CE examples are unapproved drafts with every hour figure blank, and applying twice adds nothing', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const u = await createTestUser(tx);
      const admin = { userId: u, firstName: 'Dana', lastName: 'Chief' };
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      await applyTemplate(tx, t, TEMPLATES['career-3-platoon'], admin);
      const profiles = await tx<{ status: string; is_example: boolean; complete: boolean; label: string }[]>`
        select status, is_example, app.ce_rules_complete(rules) as complete, label from ce_profiles where tenant_id = ${t}`;
      expect(profiles.length).toBe(3);
      for (const p of profiles) expect(p).toMatchObject({ status: 'draft', is_example: true, complete: false });
      const [c] = await tx<{ buckets: number; credits: number }[]>`
        select (select count(*)::int from ce_buckets where tenant_id = ${t}) as buckets,
               (select count(*)::int from ce_course_credits where tenant_id = ${t}) as credits`;
      expect(c).toEqual({ buckets: 8, credits: 1 });
    });
  });
});

