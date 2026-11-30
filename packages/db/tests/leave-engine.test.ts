import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createBank, createLeaveType, createMember, createOrgUnit, createRole, createSeat, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

const TZ = 'America/Chicago';

async function person(tx: Tx, t: string, perms: string[]) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, perms));
  return { u, m };
}

/** A 24-hour shift starting 07:00 local on `day`. */
async function shiftOn(tx: Tx, t: string, member: string, seat: string, day: string) {
  await tx`
    insert into shift_assignments (tenant_id, member_id, seat_id, during, type, source)
    values (${t}, ${member}, ${seat},
      tstzrange((${day}::date + time '07:00') at time zone ${TZ}, (${day}::date + 1 + time '07:00') at time zone ${TZ}),
      'regular', 'manual')`;
}

const DAYS = ['2027-03-01', '2027-03-04', '2027-03-07', '2027-03-10', '2028-03-01'];

async function world(tx: Tx) {
  const t = await createTenant(tx, 'Use Limit FD', TZ);
  const type = await createLeaveType(tx, t, null, 'personal');
  await tx`update leave_types set label = 'Personal' where id = ${type}`;
  const crew = await person(tx, t, ['leave.request']);
  const seat = await createSeat(tx, t, await createOrgUnit(tx, t, 'Station 1'), 'Seat');
  for (const d of DAYS) await shiftOn(tx, t, crew.m, seat, d);
  const request = (day: string) =>
    asUser(tx, { sub: crew.u, tenant_id: t }, () => tx`select app.request_leave(${type}, ${day}::date, ${day}::date, null) as id`);
  const refused = (day: string, pattern: RegExp) =>
    asUser(tx, { sub: crew.u, tenant_id: t }, () =>
      expectDbError(tx, pattern, () => tx`select app.request_leave(${type}, ${day}::date, ${day}::date, null)`));
  return { t, type, crew, request, refused };
}

describe('leave type use limits', () => {
  it('enforces "N uses per calendar year" with a clear message, per year', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await tx`update leave_types set use_limit_count = 2, use_limit_period = 'calendar_year' where id = ${w.type}`;
      await w.request(DAYS[0]!);
      await w.request(DAYS[1]!);
      await w.refused(DAYS[2]!, /Use limit: Personal can be used at most 2 times per calendar year \(2 already requested or approved in 2027\)\./);
      // A new calendar year starts a new count.
      await w.request(DAYS[4]!);
    });
  });

  it('denied and cancelled requests do not count', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await tx`update leave_types set use_limit_count = 1, use_limit_period = 'calendar_year' where id = ${w.type}`;
      const [r] = await w.request(DAYS[0]!);
      await tx`update leave_requests set status = 'cancelled' where id = ${r!.id}`;
      await w.request(DAYS[1]!);
      await w.refused(DAYS[2]!, /at most 1 time per calendar year/);
    });
  });

  it('a rolling 12-month window counts back from the request date', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await tx`update leave_types set use_limit_count = 1, use_limit_period = 'rolling_12_months' where id = ${w.type}`;
      await w.request(DAYS[0]!);
      await w.refused(DAYS[1]!, /per 12 months \(1 already requested or approved in the 12 months to 2027-03-04\)/);
      await w.request(DAYS[4]!); // 2028-03-01 is just outside 12 months of 2027-03-01
    });
  });

  it('refuses a use shorter than the minimum', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await tx`update leave_types set min_hours_per_use = 30 where id = ${w.type}`;
      await w.refused(DAYS[0]!, /Minimum use: Personal must be at least 30 h each time \(this request is 24 h\)\./);
      await tx`update leave_types set min_hours_per_use = 2 where id = ${w.type}`;
      await w.request(DAYS[0]!);
    });
  });

  it('a count needs a period, and values must be sensible', async () => {
    await withAdmin(async (tx) => {
      const t = await createTenant(tx, 'Check FD', TZ);
      const id = await createLeaveType(tx, t, null, 'x');
      await expectDbError(tx, /leave_types_use_limit_pair_check/, () => tx`update leave_types set use_limit_count = 2 where id = ${id}`);
      await expectDbError(tx, /leave_types_use_limit_count_check/, () => tx`update leave_types set use_limit_count = 0, use_limit_period = 'calendar_year' where id = ${id}`);
      await expectDbError(tx, /leave_types_use_limit_period_check/, () => tx`update leave_types set use_limit_count = 1, use_limit_period = 'fiscal' where id = ${id}`);
      await expectDbError(tx, /leave_types_min_hours_per_use_check/, () => tx`update leave_types set min_hours_per_use = 0 where id = ${id}`);
    });
  });
});

async function reviewWorld(tx: Tx, name = 'Expiry FD') {
  const t = await createTenant(tx, name, TZ);
  const bank = await createBank(tx, t, 'vacation');
  const manager = await person(tx, t, ['leave.manage']);
  const crew = await person(tx, t, ['leave.request']);
  await tx`insert into leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, note)
           values (${t}, ${crew.m}, ${bank}, 'adjust', 30, '2023-01-31', 'opening balance')`;
  const [r] = await tx<{ id: string }[]>`
    insert into leave_expiry_reviews (tenant_id, member_id, bank_id, due_date, hours, policy_version)
    values (${t}, ${crew.m}, ${bank}, '2026-01-31', 20, 1) returning id`;
  return { t, bank, manager, crew, review: r!.id };
}

const ledger = (tx: Tx, member: string) =>
  tx<{ kind: string; hours: number; run_key: string | null }[]>`
    select kind, hours::float8 as hours, run_key from leave_ledger where member_id = ${member} order by id`;

describe('leave expiry reviews', () => {
  it('are visible only in the same department, to the member or leave viewers, and never written directly', async () => {
    await withAdmin(async (tx) => {
      const a = await reviewWorld(tx, 'A');
      const b = await reviewWorld(tx, 'B');
      await asUser(tx, { sub: a.manager.u, tenant_id: a.t }, async () => {
        const rows = await tx`select distinct tenant_id from leave_expiry_reviews`;
        expect(rows.map((r) => r.tenant_id)).toEqual([a.t]);
        await expectDbError(tx, /permission denied/, () =>
          tx`insert into leave_expiry_reviews (tenant_id, member_id, bank_id, due_date, hours) values (${b.t}, ${b.crew.m}, ${b.bank}, '2026-02-01', 1)`);
        await expectDbError(tx, /permission denied/, () => tx`update leave_expiry_reviews set status = 'kept' where id = ${a.review}`);
        await expectDbError(tx, /permission denied/, () => tx`delete from leave_expiry_reviews where id = ${a.review}`);
      });
      await asUser(tx, { sub: a.crew.u, tenant_id: a.t }, async () => {
        expect((await tx`select id from leave_expiry_reviews`).length).toBe(1);
      });
      const other = await person(tx, a.t, ['leave.request']);
      await asUser(tx, { sub: other.u, tenant_id: a.t }, async () => {
        expect((await tx`select id from leave_expiry_reviews`).length).toBe(0);
      });
    });
  });

  it('expiring posts one expire entry to the ledger and records the decision', async () => {
    await withAdmin(async (tx) => {
      const w = await reviewWorld(tx);
      await asUser(tx, { sub: w.manager.u, tenant_id: w.t }, () => tx`select app.decide_leave_expiry(${w.review}, true, null)`);
      expect(await ledger(tx, w.crew.m)).toEqual([
        { kind: 'adjust', hours: 30, run_key: null },
        { kind: 'expire', hours: -20, run_key: `age-review:${w.review}` },
      ]);
      const [r] = await tx`select status, decided_by, decided_at is not null as decided from leave_expiry_reviews where id = ${w.review}`;
      expect(r).toMatchObject({ status: 'expired', decided_by: w.manager.u, decided: true });
      await asUser(tx, { sub: w.manager.u, tenant_id: w.t }, () =>
        expectDbError(tx, /already decided/, () => tx`select app.decide_leave_expiry(${w.review}, true, null)`));
    });
  });

  it('never expires more than the current balance', async () => {
    await withAdmin(async (tx) => {
      const w = await reviewWorld(tx);
      await tx`insert into leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, note)
               values (${w.t}, ${w.crew.m}, ${w.bank}, 'adjust', -25, '2026-02-01', 'used outside SomaOS')`;
      await asUser(tx, { sub: w.manager.u, tenant_id: w.t }, () => tx`select app.decide_leave_expiry(${w.review}, true, null)`);
      expect((await ledger(tx, w.crew.m)).at(-1)).toEqual({ kind: 'expire', hours: -5, run_key: `age-review:${w.review}` });
    });
  });

  it('keeping needs a reason and changes no balance', async () => {
    await withAdmin(async (tx) => {
      const w = await reviewWorld(tx);
      await asUser(tx, { sub: w.manager.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /give a reason/, () => tx`select app.decide_leave_expiry(${w.review}, false, 'ok')`);
        await tx`select app.decide_leave_expiry(${w.review}, false, 'Approved by the chief')`;
      });
      expect((await ledger(tx, w.crew.m)).length).toBe(1);
      const [r] = await tx`select status, decision_note from leave_expiry_reviews where id = ${w.review}`;
      expect(r).toMatchObject({ status: 'kept', decision_note: 'Approved by the chief' });
    });
  });

  it('only department-wide leave managers decide, and only in their department', async () => {
    await withAdmin(async (tx) => {
      const a = await reviewWorld(tx, 'A');
      const b = await reviewWorld(tx, 'B');
      await asUser(tx, { sub: a.crew.u, tenant_id: a.t }, () =>
        expectDbError(tx, /leave.manage required/, () => tx`select app.decide_leave_expiry(${a.review}, true, null)`));
      await asUser(tx, { sub: a.manager.u, tenant_id: a.t }, () =>
        expectDbError(tx, /unknown expiry review/, () => tx`select app.decide_leave_expiry(${b.review}, true, null)`));
    });
  });

  it('decisions are audited', async () => {
    await withAdmin(async (tx) => {
      const w = await reviewWorld(tx);
      await asUser(tx, { sub: w.manager.u, tenant_id: w.t }, () => tx`select app.decide_leave_expiry(${w.review}, false, 'Kept by approval')`);
      const [r] = await tx`select count(*)::int as n from audit_log where table_name = 'leave_expiry_reviews' and record_id = ${w.review}`;
      expect(r!.n).toBeGreaterThanOrEqual(2);
    });
  });
});
