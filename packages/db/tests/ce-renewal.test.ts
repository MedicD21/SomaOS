import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createCredentialType, createMember, createOrgUnit, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

type Who = { u: string; m: string };

async function person(tx: Tx, t: string, opts: { perms?: string[]; scope?: Parameters<typeof grantRole>[4] } = {}): Promise<Who> {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (opts.perms?.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, opts.perms), opts.scope);
  return { u, m };
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const unit = await createOrgUnit(tx, t);
  const cred = await createCredentialType(tx, t, 'medic', { kind: 'fixed_cycle', month: 3, day: 31, years: 2 });
  const mgr = await person(tx, t, { perms: ['training.course.manage', 'training.attendance.manage', 'training.compliance.view'] });
  const scopedMgr = await person(tx, t, { perms: ['training.course.manage', 'training.attendance.manage'], scope: { scopeKind: 'org_unit', orgUnitId: unit } });
  const viewer = await person(tx, t, { perms: ['training.course.view'] });
  const m1 = await person(tx, t, { perms: ['training.course.view'] });
  const m2 = await person(tx, t, { perms: ['training.course.view'] });
  const [category] = await tx<{ id: string }[]>`insert into training_categories (tenant_id, key, label) values (${t}, 'ems', 'EMS') returning id`;
  const [course] = await tx<{ id: string }[]>`
    insert into training_courses (tenant_id, key, label, category_id, default_hours) values (${t}, 'cardio', 'Cardio refresher', ${category!.id}, 4) returning id`;
  return { t, unit, cred, mgr, scopedMgr, viewer, m1, m2, course: course!.id };
}
type W = Awaited<ReturnType<typeof world>>;
const as = <T>(tx: Tx, w: { t: string }, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);

async function buckets(tx: Tx) {
  for (const [key, label, kind] of [['core', 'Core', 'component'], ['local', 'Local', 'component'], ['elective', 'Elective', 'component'], ['cardio', 'Cardiology', 'topic']] as const) {
    await tx`select app.save_ce_bucket(null, ${key}, ${label}, ${kind}, null)`;
  }
}
const RULES = { totalHours: 20, components: [{ key: 'core', hours: 10, topics: [{ key: 'cardio', hours: 2 }] }, { key: 'local', hours: 5 }, { key: 'elective', hours: 5 }], caps: [], overflow: 'elective' };
const draft = async (tx: Tx, w: W, rules: unknown = RULES, key = 'medic_renewal') =>
  (await tx<{ id: string }[]>`select app.save_ce_profile_draft(${key}, 'Medic renewal', ${w.cred}, ${tx.json(rules as never)}, 'test') as id`)[0]!.id;

/** A completed class for a member (inserted as the database owner, like the training functions would). */
async function attended(tx: Tx, w: W, member: string, hours = 4, startsAt = '2026-01-10T15:00:00Z') {
  const [s] = await tx<{ id: string }[]>`
    insert into training_sessions (tenant_id, course_id, title, starts_at, ends_at, duration_hours, status)
    values (${w.t}, ${w.course}, 'Cardio class', ${startsAt}, ${startsAt}::timestamptz + interval '4 hours', 4, 'completed') returning id`;
  const [e] = await tx<{ id: string }[]>`insert into training_enrollments (tenant_id, session_id, member_id, source) values (${w.t}, ${s!.id}, ${member}, 'added') returning id`;
  await tx`insert into training_attendance (tenant_id, enrollment_id, session_id, member_id, status, hours) values (${w.t}, ${e!.id}, ${s!.id}, ${member}, 'attended', ${hours})`;
  return { session: s!.id, enrollment: e!.id };
}

describe('CE configuration writes', () => {
  it('need department-wide training.course.manage; no direct writes', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      for (const who of [w.scopedMgr, w.viewer]) {
        await as(tx, w, who, async () => {
          await expectDbError(tx, /training\.course\.manage required/, () => tx`select app.save_ce_bucket(null, 'core', 'Core', 'component', null)`);
          await expectDbError(tx, /permission denied/, () => tx`insert into ce_buckets (tenant_id, key, label, kind) values (${w.t}, 'x', 'X', 'component')`);
        });
      }
      await as(tx, w, w.mgr, async () => {
        await buckets(tx);
        await draft(tx, w);
        await expectDbError(tx, /permission denied/, () => tx`update ce_profiles set label = 'x'`);
      });
    });
  });

  it('validates rules and stores a labelled snapshot', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.mgr, async () => {
        await buckets(tx);
        const bad: [unknown, RegExp][] = [
          [{ totalHours: 20, components: [] }, /between 1 and 20 components/],
          [{ totalHours: 20, components: [{ key: 'nope', hours: 1 }] }, /Unknown component "nope"/],
          [{ totalHours: 20, components: [{ key: 'cardio', hours: 1 }] }, /Unknown component "cardio"/],
          [{ totalHours: 20, components: [{ key: 'core', hours: 1 }, { key: 'core', hours: 1 }] }, /listed twice/],
          [{ totalHours: -1, components: [{ key: 'core', hours: 1 }] }, /Total hours/],
          [{ totalHours: 20, components: [{ key: 'core', hours: 'ten' }] }, /Hours for "core"/],
          [{ totalHours: 20, components: [{ key: 'core', hours: 1, topics: [{ key: 'local', hours: 1 }] }] }, /Unknown topic "local"/],
          [{ totalHours: 20, components: [{ key: 'core', hours: 1 }], overflow: 'local' }, /overflow component/],
          [{ totalHours: 20, components: [{ key: 'core', hours: 1 }], caps: [{ format: 'bad code!', maxHours: 1 }] }, /format code/],
        ];
        for (const [rules, re] of bad) await expectDbError(tx, re, () => draft(tx, w, rules));
        const id = await draft(tx, w);
        const [row] = await tx<{ rules: { components: { label: string; topics: { label: string }[] }[] }; version: number; status: string }[]>`select rules, version, status from ce_profiles where id = ${id}`;
        expect(row!.version).toBe(1);
        expect(row!.status).toBe('draft');
        expect(row!.rules.components[0]!.label).toBe('Core');
        expect(row!.rules.components[0]!.topics[0]!.label).toBe('Cardiology');
      });
    });
  });

  it('a draft is edited in place; approval needs every figure and a source; approved versions are frozen', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.mgr, async () => {
        await buckets(tx);
        const blank = { ...RULES, totalHours: null };
        const id = await draft(tx, w, blank);
        expect(await draft(tx, w, blank)).toBe(id);
        await expectDbError(tx, /Fill in every hour figure/, () => tx`select app.approve_ce_profile(${id}, '2026-01-01', 'Registry handbook 2026')`);
        await draft(tx, w);
        await expectDbError(tx, /Say where these hour figures come from/, () => tx`select app.approve_ce_profile(${id}, '2026-01-01', 'x')`);
        await tx`select app.approve_ce_profile(${id}, '2026-01-01', 'Registry handbook 2026')`;
        await expectDbError(tx, /Only a draft/, () => tx`select app.approve_ce_profile(${id}, '2026-01-01', 'Registry handbook 2026')`);
        // The next save starts version 2; approving it from a later date ends version 1 the day before.
        const v2 = await draft(tx, w, { ...RULES, totalHours: 24 });
        expect(v2).not.toBe(id);
        await tx`select app.approve_ce_profile(${v2}, '2027-04-01', 'Registry handbook 2027')`;
        const rows = await tx<{ version: number; effective_from: string; effective_to: string | null }[]>`
          select version, effective_from::text, effective_to::text from ce_profiles order by version`;
        expect(rows).toEqual([{ version: 1, effective_from: '2026-01-01', effective_to: '2027-03-31' }, { version: 2, effective_from: '2027-04-01', effective_to: null }]);
        // Starting before an approved version overlaps it.
        const v3 = await draft(tx, w);
        await expectDbError(tx, /overlaps another approved version/, () => tx`select app.approve_ce_profile(${v3}, '2025-06-01', 'Registry handbook 2025')`);
        // A profile belongs to one credential type.
        const other = (await tx<{ id: string }[]>`select id from credential_types where key = 'medic'`)[0]!.id;
        expect(other).toBe(w.cred);
      });
      // Even the table owner cannot change an approved version's rules.
      await expectDbError(tx, /cannot be changed/, () => tx`update ce_profiles set rules = '{"x":1}' where tenant_id = ${w.t} and version = 1`);
    });
  });

  it('a profile stays on its credential type, and archiving hides it from renewals', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const otherType = await createCredentialType(tx, w.t, 'cpr', { kind: 'months', months: 24 });
      await as(tx, w, w.mgr, async () => {
        await buckets(tx);
        await draft(tx, w);
        await expectDbError(tx, /another credential type/, () => tx`select app.save_ce_profile_draft('medic_renewal', 'X', ${otherType}, ${tx.json(RULES as never)}, null)`);
        await expectDbError(tx, /at least 5 characters/, () => tx`select app.archive_ce_profile('medic_renewal', 'no')`);
        await tx`select app.archive_ce_profile('medic_renewal', 'Replaced by the state profile')`;
        await expectDbError(tx, /archived/, () => draft(tx, w));
      });
    });
  });

  it('course credit lines replace the old ones (which stay, archived) and are validated', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.mgr, async () => {
        await buckets(tx);
        await draft(tx, w);
        const lines = [{ profileKey: null, component: 'core', topic: 'cardio', hours: 2 }, { profileKey: 'medic_renewal', component: 'local', topic: null, hours: null }];
        expect((await tx<{ n: number }[]>`select app.save_ce_course_credit(${w.course}, 'CN-123', 'F1', ${tx.json(lines as never)}) as n`)[0]!.n).toBe(2);
        await tx`select app.save_ce_course_credit(${w.course}, 'CN-123', 'F1', ${tx.json([lines[0]] as never)})`;
        const rows = await tx<{ live: number; archived: number }[]>`
          select count(*) filter (where archived_at is null)::int as live, count(*) filter (where archived_at is not null)::int as archived from ce_course_credits`;
        expect(rows[0]).toEqual({ live: 1, archived: 2 });
        const [course] = await tx<{ ce_course_number: string; delivery_format: string }[]>`select ce_course_number, delivery_format from training_courses where id = ${w.course}`;
        expect(course).toEqual({ ce_course_number: 'CN-123', delivery_format: 'F1' });
        await expectDbError(tx, /Unknown component "cardio"/, () => tx`select app.save_ce_course_credit(${w.course}, null, null, ${tx.json([{ component: 'cardio' }] as never)})`);
        await expectDbError(tx, /Unknown renewal profile/, () => tx`select app.save_ce_course_credit(${w.course}, null, null, ${tx.json([{ component: 'core', profileKey: 'nope' }] as never)})`);
        await expectDbError(tx, /more than 0/, () => tx`select app.save_ce_course_credit(${w.course}, null, null, ${tx.json([{ component: 'core', hours: 0 }] as never)})`);
        await expectDbError(tx, /delivery_format_check/, () => tx`select app.save_ce_course_credit(${w.course}, null, 'not a code', '[]')`);
      });
    });
  });
});

describe('CE credit reads and overrides', () => {
  async function setup(tx: Tx) {
    const w = await world(tx);
    await as(tx, w, w.mgr, async () => {
      await buckets(tx);
      await draft(tx, w);
      await tx`select app.save_ce_course_credit(${w.course}, 'CN-9', 'F1', ${tx.json([{ component: 'core', topic: 'cardio', hours: null }] as never)})`;
    });
    await tx`insert into member_credentials (tenant_id, member_id, type_id, issued_on, expires_on) values (${w.t}, ${w.m1.m}, ${w.cred}, '2025-04-01', '2027-03-31')`;
    const c1 = await attended(tx, w, w.m1.m);
    const c2 = await attended(tx, w, w.m2.m);
    return { w, c1, c2 };
  }

  it('a completed class shows up as credit with its evidence and course lines; members see only their own', async () => {
    await withAdmin(async (tx) => {
      const { w, c1 } = await setup(tx);
      const mine = await as(tx, w, w.m1, () => tx<{ member_id: string; hours: string; course_number: string; credit_lines: unknown[]; marked_by_name: string; corrections: number }[]>`
        select member_id, hours::text, course_number, credit_lines, marked_by_name, corrections from app.ce_class_credits(${[w.m1.m, w.m2.m]})`);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ member_id: w.m1.m, hours: '4.00', course_number: 'CN-9', corrections: 0 });
      expect(mine[0]!.credit_lines).toEqual([{ profileKey: null, component: 'core', topic: 'cardio', hours: null }]);
      const creds = await as(tx, w, w.m1, () => tx`select * from app.ce_renewal_credentials(${[w.m1.m, w.m2.m]})`);
      expect(creds).toHaveLength(1);
      // A department-wide compliance viewer sees both.
      expect(await as(tx, w, w.mgr, () => tx`select 1 from app.ce_class_credits(${[w.m1.m, w.m2.m]})`)).toHaveLength(2);
      // A correction flows through; a cancelled session's hours vanish.
      await tx`insert into training_attendance (tenant_id, enrollment_id, session_id, member_id, status, hours, supersedes_id)
               select tenant_id, enrollment_id, session_id, member_id, 'partial', 2, id from training_attendance where enrollment_id = ${c1.enrollment}`;
      const after = await as(tx, w, w.m1, () => tx<{ hours: string; corrections: number }[]>`select hours::text, corrections from app.ce_class_credits(${[w.m1.m]})`);
      expect(after[0]).toEqual({ hours: '2.00', corrections: 1 });
      await tx`update training_sessions set status = 'cancelled', cancelled_reason = 'test' where id = ${c1.session}`;
      expect(await as(tx, w, w.m1, () => tx`select 1 from app.ce_class_credits(${[w.m1.m]})`)).toHaveLength(0);
    });
  });

  it('overrides need department-wide attendance.manage, never your own, and are append-only', async () => {
    await withAdmin(async (tx) => {
      const { w, c1 } = await setup(tx);
      const assign = [{ component: 'local', topic: null, hours: 2 }];
      await as(tx, w, w.scopedMgr, async () => {
        await expectDbError(tx, /department-wide training\.attendance\.manage/, () => tx`select app.override_ce_allocation(${c1.enrollment}, 'medic_renewal', 'exclude', '[]', 'Duplicate record')`);
      });
      await as(tx, w, w.mgr, async () => {
        await expectDbError(tx, /at least 5 characters/, () => tx`select app.override_ce_allocation(${c1.enrollment}, 'medic_renewal', 'exclude', '[]', 'no')`);
        await expectDbError(tx, /at least one credit line/, () => tx`select app.override_ce_allocation(${c1.enrollment}, 'medic_renewal', 'assign', '[]', 'Counts as local')`);
        await expectDbError(tx, /unknown renewal profile/, () => tx`select app.override_ce_allocation(${c1.enrollment}, 'nope', 'exclude', '[]', 'Duplicate record')`);
        await tx`select app.override_ce_allocation(${c1.enrollment}, 'medic_renewal', 'assign', ${tx.json(assign as never)}, 'Counts as local protocol update')`;
        await tx`select app.override_ce_allocation(${c1.enrollment}, 'medic_renewal', 'auto', '[]', 'Back to the course mapping')`;
      });
      const mgrEnrollment = (await attended(tx, w, w.mgr.m)).enrollment;
      await as(tx, w, w.mgr, async () => {
        await expectDbError(tx, /your own CE/, () => tx`select app.override_ce_allocation(${mgrEnrollment}, 'medic_renewal', 'exclude', '[]', 'Not mine to judge')`);
      });
      const history = await as(tx, w, w.m1, () => tx<{ action: string; created_by_name: string }[]>`select action, created_by_name from app.ce_overrides(${[w.m1.m]})`);
      expect(history.map((h) => h.action)).toEqual(['assign', 'auto']);
      expect(await as(tx, w, w.m2, () => tx`select 1 from app.ce_overrides(${[w.m1.m]})`)).toHaveLength(0);
      await expectDbError(tx, /append-only|not allowed|forbidden|cannot/i, () => tx`update ce_allocation_overrides set reason = 'changed history'`);
      await expectDbError(tx, /append-only|not allowed|forbidden|cannot/i, () => tx`delete from ce_allocation_overrides`);
    });
  });

  it('planned classes list future enrolled sessions with their CE lines', async () => {
    await withAdmin(async (tx) => {
      const { w } = await setup(tx);
      const start = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const [s] = await tx<{ id: string }[]>`
        insert into training_sessions (tenant_id, course_id, title, starts_at, ends_at, duration_hours, status)
        values (${w.t}, ${w.course}, 'Next cardio', ${start}, ${start}::timestamptz + interval '3 hours', 3, 'scheduled') returning id`;
      await tx`insert into training_enrollments (tenant_id, session_id, member_id, source) values (${w.t}, ${s!.id}, ${w.m1.m}, 'signed_up')`;
      const rows = await as(tx, w, w.m1, () => tx<{ session_title: string; hours: string }[]>`select session_title, hours::text from app.ce_planned_classes(${[w.m1.m]})`);
      expect(rows).toEqual([{ session_title: 'Next cardio', hours: '3.00' }]);
    });
  });
});

describe('CE tables are isolated by department', () => {
  it('a manager in one department sees none of another department\'s buckets, profiles, course credit or overrides', async () => {
    await withAdmin(async (tx) => {
      const a = await setupFor(tx);
      const b = await setupFor(tx);
      for (const w of [a, b]) {
        const counts = await as(tx, w, w.mgr, async () => {
          const out: Record<string, string[]> = {};
          for (const table of ['ce_buckets', 'ce_profiles', 'ce_course_credits', 'ce_allocation_overrides']) {
            out[table] = (await tx<{ tenant_id: string }[]>`select distinct tenant_id from ${tx(table)}`).map((r) => r.tenant_id);
          }
          return out;
        });
        for (const [table, tenants] of Object.entries(counts)) expect(tenants, table).toEqual([w.t]);
      }
    });
  });
});

async function setupFor(tx: Tx) {
  const w = await world(tx);
  await as(tx, w, w.mgr, async () => {
    await buckets(tx);
    await draft(tx, w);
    await tx`select app.save_ce_course_credit(${w.course}, null, null, ${tx.json([{ component: 'core' }] as never)})`;
  });
  const { enrollment } = await attended(tx, w, w.m1.m);
  await as(tx, w, w.mgr, () => tx`select app.override_ce_allocation(${enrollment}, 'medic_renewal', 'exclude', '[]', 'Isolation test')`);
  return w;
}
