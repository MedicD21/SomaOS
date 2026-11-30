import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createMember, createOrgUnit, createRole, createSeat, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, perms: string[] = [], employment = 'career_full_time') {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  await tx`update members set employment_type = ${employment} where id = ${m}`;
  if (perms.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, perms));
  return { u, m };
}
const as = <T>(tx: Tx, t: string, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: t }, fn);

/** Rows of tenants A and B (inserted as superuser); a user of A sees only A's and cannot write directly. */
async function isolation(tx: Tx, table: string, insertRow: (t: string, owner: string) => Promise<unknown>) {
  const a = await createTenant(tx, 'Iso A');
  const b = await createTenant(tx, 'Iso B');
  const ua = await userInTenant(tx, a);
  await insertRow(a, ua);
  await insertRow(b, await userInTenant(tx, b));
  await asUser(tx, { sub: ua, tenant_id: a }, async () => {
    const rows = await tx<{ tenant_id: string }[]>`select distinct tenant_id from ${tx(table)}`;
    expect(rows.map((r) => r.tenant_id)).toEqual([a]);
    await expectDbError(tx, /permission denied/, () => tx`insert into ${tx(table)} (tenant_id) values (${b})`);
    await expectDbError(tx, /permission denied/, () => tx`update ${tx(table)} set tenant_id = ${b}`);
  });
}

describe('tenant isolation', () => {
  it('schedule_groups', async () => {
    await withAdmin((tx) => isolation(tx, 'schedule_groups', (t) => tx`insert into schedule_groups (tenant_id, key, label) values (${t}, 'medic', 'Medic units')`));
  });

  it('schedule_settings', async () => {
    await withAdmin((tx) => isolation(tx, 'schedule_settings', (t) => tx`insert into schedule_settings (tenant_id, day_start) values (${t}, '06:00')`));
  });

  it('schedule_view_prefs', async () => {
    await withAdmin((tx) =>
      isolation(tx, 'schedule_view_prefs', (t, owner) => tx`insert into schedule_view_prefs (tenant_id, user_id, view, name) values (${t}, ${owner}, 'daily', 'Mine')`));
  });
});

describe('schedule groups, unit links, seat splits and settings', () => {
  it('only department-wide scheduling.config.manage writes them, through the functions', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const unit = await createOrgUnit(tx, t, 'Medic 1');
      const seat = await createSeat(tx, t, unit, 'Paramedic');
      const admin = await person(tx, t, ['scheduling.config.manage']);
      const crew = await person(tx, t, ['scheduling.roster.view']);

      await as(tx, t, crew, async () => {
        await expectDbError(tx, /not allowed/, () => tx`select app.save_schedule_group(null, 'command', 'Command', 'command', 1)`);
        await expectDbError(tx, /permission denied/, () => tx`insert into schedule_groups (tenant_id, key, label) values (${t}, 'k', 'K')`);
        await expectDbError(tx, /not allowed/, () => tx`select app.set_seat_splits(${seat}, '[]'::jsonb)`);
        await expectDbError(tx, /not allowed/, () => tx`select app.save_schedule_settings('06:00', '{}'::jsonb)`);
      });

      await as(tx, t, admin, async () => {
        const [{ id }] = await tx<[{ id: string }]>`select app.save_schedule_group(null, 'command', 'Command units', 'command', 2) as id`;
        await expectDbError(tx, /pattern key/i, () => tx`select app.save_schedule_group(null, 'bad', 'Bad', 'Not A Key', 1)`);
        await expectDbError(tx, /already/, () => tx`select app.save_schedule_group(null, 'command', 'Again', 'command', 1)`);
        await tx`select app.save_schedule_group(${id}, 'command', 'Command', 'command', 3)`;
        await tx`select app.set_unit_schedule_group(${unit}, ${id})`;
        const [u] = await tx<{ g: string }[]>`select schedule_group_id as g from org_units where id = ${unit}`;
        expect(u!.g).toBe(id);
        await tx`select app.set_schedule_group_status(${id}, 'archived')`;
        await expectDbError(tx, /archived/, () => tx`select app.set_unit_schedule_group(${unit}, ${id})`);
        await tx`select app.set_unit_schedule_group(${unit}, null)`;

        await tx`select app.set_seat_splits(${seat}, ${tx.json([{ label: '06–12 / 12–06', breaks: [6] }, { label: 'AM / PM', breaks: [12] }])})`;
        await expectDbError(tx, /split/i, () => tx`select app.set_seat_splits(${seat}, ${tx.json([{ label: 'Bad', breaks: [0] }])})`);
        await expectDbError(tx, /split/i, () => tx`select app.set_seat_splits(${seat}, ${tx.json([{ label: '', breaks: [6] }])})`);
        await expectDbError(tx, /split/i, () => tx`select app.set_seat_splits(${seat}, ${tx.json([{ label: 'X', breaks: [12, 6] }])})`);
        const [s] = await tx<{ splits: unknown }[]>`select splits from seats where id = ${seat}`;
        expect(s!.splits).toEqual([{ label: '06–12 / 12–06', breaks: [6] }, { label: 'AM / PM', breaks: [12] }]);

        await tx`select app.save_schedule_settings('06:00', ${tx.json({ career_full_time: 12 })})`;
        await tx`select app.save_schedule_settings('06:30', ${tx.json({ career_full_time: 18, career_part_time: null })})`;
        const [st] = await tx<{ day_start: string; claim_max_hours: unknown }[]>`select day_start, claim_max_hours from schedule_settings`;
        expect(st).toEqual({ day_start: '06:30', claim_max_hours: { career_full_time: 18 } });
        await expectDbError(tx, /HH:MM/, () => tx`select app.save_schedule_settings('6am', '{}'::jsonb)`);
        await expectDbError(tx, /employment type/, () => tx`select app.save_schedule_settings('06:00', ${tx.json({ wizard: 4 })})`);
        await expectDbError(tx, /between 1 and 48/, () => tx`select app.save_schedule_settings('06:00', ${tx.json({ career_full_time: 0 })})`);
      });

      const audited = await tx<{ table_name: string }[]>`
        select distinct table_name from audit_log where tenant_id = ${t} and table_name in ('schedule_groups', 'schedule_settings', 'seats', 'org_units')`;
      expect(audited.map((r) => r.table_name).sort()).toEqual(['org_units', 'schedule_groups', 'schedule_settings', 'seats']);
    });
  });
});

describe('saved schedule views', () => {
  it('belong to their author only, are named per view and are archived, never deleted', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx);
      const a = await person(tx, t);
      const b = await person(tx, t);
      let id = '';
      await as(tx, t, a, async () => {
        [{ id }] = await tx<[{ id: string }]>`select app.save_schedule_view_pref('daily', 'Medic units', ${tx.json({ group: 'medic' })}) as id`;
        const [again] = await tx<{ id: string }[]>`select app.save_schedule_view_pref('daily', 'medic units', ${tx.json({ group: 'all' })}) as id`;
        expect(again!.id).toBe(id);
        await expectDbError(tx, /view/, () => tx`select app.save_schedule_view_pref('weekly', 'x', '{}'::jsonb)`);
        await expectDbError(tx, /permission denied/, () => tx`delete from schedule_view_prefs`);
      });
      await as(tx, t, b, async () => {
        expect(await tx`select id from schedule_view_prefs`).toHaveLength(0);
        await expectDbError(tx, /not found/, () => tx`select app.archive_schedule_view_pref(${id})`);
      });
      await as(tx, t, a, async () => {
        await tx`select app.archive_schedule_view_pref(${id})`;
        const rows = await tx<{ status: string; settings: unknown }[]>`select status, settings from schedule_view_prefs`;
        expect(rows).toEqual([{ status: 'archived', settings: { group: 'all' } }]);
      });
    });
  });
});

describe('partial open-shift claims', () => {
  async function world(tx: Tx) {
    const t = await createTenant(tx);
    const unit = await createOrgUnit(tx, t, 'Medic 1');
    const seat = await createSeat(tx, t, unit, 'Paramedic');
    const officer = await person(tx, t, ['scheduling.roster.edit', 'scheduling.config.manage']);
    const ft = await person(tx, t, ['scheduling.openshift.claim'], 'career_full_time');
    const ft2 = await person(tx, t, ['scheduling.openshift.claim'], 'career_full_time');
    const pt = await person(tx, t, ['scheduling.openshift.claim'], 'career_part_time');
    await as(tx, t, officer, () => tx`select app.save_schedule_settings('06:00', ${tx.json({ career_full_time: 18 })})`);
    const [{ id: open }] = await as(tx, t, officer, () => tx<[{ id: string }]>`
      select app.post_open_shift(${seat}, date_trunc('hour', now()) + interval '10 days', date_trunc('hour', now()) + interval '11 days', 'overtime', 'Vacation cover') as id`);
    const [{ lo }] = await tx<[{ lo: Date }]>`select lower(during) as lo from open_shifts where id = ${open}`;
    const h = (n: number) => new Date(lo.getTime() + n * 3.6e6).toISOString();
    return { t, seat, officer, ft, ft2, pt, open, h };
  }

  it('limits the hours by employment type and keeps the piece inside the open shift', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w.t, w.ft, async () => {
        await expectDbError(tx, /at most 18 h/, () => tx`select app.claim_open_shift(${w.open}, null)`);
        await expectDbError(tx, /at most 18 h/, () => tx`select app.claim_open_shift_part(${w.open}, ${w.h(0)}, ${w.h(24)}, null)`);
        await expectDbError(tx, /inside the open shift/, () => tx`select app.claim_open_shift_part(${w.open}, ${w.h(-1)}, ${w.h(6)}, null)`);
        await tx`select app.claim_open_shift_part(${w.open}, ${w.h(0)}, ${w.h(12)}, 'AM half')`;
      });
      await as(tx, w.t, w.pt, async () => {
        await tx`select app.claim_open_shift(${w.open}, null)`; // part-time: no limit configured
      });
    });
  });

  it('approving a piece fills it and re-posts the rest, moving claims that fit the rest', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const [{ id: am }] = await as(tx, w.t, w.ft, () => tx<[{ id: string }]>`select app.claim_open_shift_part(${w.open}, ${w.h(0)}, ${w.h(12)}, null) as id`);
      const [{ id: pm }] = await as(tx, w.t, w.ft2, () => tx<[{ id: string }]>`select app.claim_open_shift_part(${w.open}, ${w.h(12)}, ${w.h(24)}, null) as id`);
      const [{ id: whole }] = await as(tx, w.t, w.pt, () => tx<[{ id: string }]>`select app.claim_open_shift(${w.open}, null) as id`);

      await as(tx, w.t, w.officer, () => tx`select app.decide_claim(${am}, true, null)`);

      const asg = await tx<{ member_id: string; lo: Date; hi: Date }[]>`
        select member_id, lower(during) as lo, upper(during) as hi from shift_assignments where seat_id = ${w.seat} and status = 'scheduled'`;
      expect(asg).toEqual([{ member_id: w.ft.m, lo: new Date(w.h(0)), hi: new Date(w.h(12)) }]);
      const opens = await tx<{ id: string; status: string; lo: Date; hi: Date }[]>`
        select id, status, lower(during) as lo, upper(during) as hi from open_shifts where seat_id = ${w.seat} order by created_at, lower(during)`;
      expect(opens.map((o) => [o.status, o.lo.toISOString(), o.hi.toISOString()])).toEqual([
        ['filled', w.h(0), w.h(24)],
        ['open', w.h(12), w.h(24)],
      ]);
      const claims = await tx<{ id: string; status: string; open_shift_id: string }[]>`
        select id, status, open_shift_id from open_shift_claims where id in (${pm}, ${whole})`;
      expect(claims.find((c) => c.id === pm)).toMatchObject({ status: 'pending', open_shift_id: opens[1]!.id });
      expect(claims.find((c) => c.id === whole)).toMatchObject({ status: 'superseded' });

      // The moved claim can be approved on the remaining piece.
      await as(tx, w.t, w.officer, () => tx`select app.decide_claim(${pm}, true, null)`);
      const [n] = await tx<{ n: number }[]>`select count(*)::int as n from shift_assignments where seat_id = ${w.seat} and status = 'scheduled'`;
      expect(n!.n).toBe(2);
    });
  });

  it('a whole claim still fills the whole open shift', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const [{ id }] = await as(tx, w.t, w.pt, () => tx<[{ id: string }]>`select app.claim_open_shift(${w.open}, null) as id`);
      await as(tx, w.t, w.officer, () => tx`select app.decide_claim(${id}, true, null)`);
      const opens = await tx<{ status: string }[]>`select status from open_shifts where seat_id = ${w.seat}`;
      expect(opens).toEqual([{ status: 'filled' }]);
    });
  });
});
