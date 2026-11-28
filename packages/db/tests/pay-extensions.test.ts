import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { addLedger, createBank, createMember, createOrgUnit, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, opts: { perms?: string[]; scope?: Parameters<typeof grantRole>[4] } = {}) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (opts.perms?.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, opts.perms), opts.scope);
  return { u, m };
}

const SNAP = { rows: [] };
const FIXED = { kind: 'fixed', month: 7, day: 4 };

const balance = async (tx: Tx, member: string, bank: string) => {
  const r = (await tx<{ r: string }[]>`select current_user as r`)[0]!.r;
  await tx`reset role`;
  const rows = await tx<{ h: string | null }[]>`select sum(hours) as h from leave_ledger where member_id = ${member} and bank_id = ${bank}`;
  if (r !== 'postgres') await tx`select set_config('role', ${r}, true)`;
  return Number(rows[0]!.h ?? 0);
};

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const bank = await createBank(tx, t, 'comp_time');
  const payroll = await person(tx, t, { perms: ['pay.manage'] });
  const member = await person(tx, t);
  return { t, bank, payroll, member };
}

const insertHoliday = (tx: Tx, t: string, key = 'h') =>
  tx`insert into holidays (tenant_id, key, label, rule, hours) values (${t}, ${key}, 'Holiday', ${tx.json(FIXED)}, 8)`;

describe('holidays', () => {
  it('are isolated by department and cannot be written directly', async () => {
    await withAdmin(async (tx) => {
      const a = await createTenant(tx, 'Iso A');
      const b = await createTenant(tx, 'Iso B');
      await insertHoliday(tx, a);
      await insertHoliday(tx, b);
      const u = await userInTenant(tx, a);
      await asUser(tx, { sub: u, tenant_id: a }, async () => {
        expect((await tx<{ tenant_id: string }[]>`select distinct tenant_id from holidays`).map((r) => r.tenant_id)).toEqual([a]);
        await expectDbError(tx, /permission denied/, () => insertHoliday(tx, b, 'x'));
      });
    });
  });

  it('only department-wide pay.manage saves and archives; every member reads them', async () => {
    await withAdmin(async (tx) => {
      const { t, payroll, member } = await world(tx);
      const unit = await createOrgUnit(tx, t);
      const scoped = await person(tx, t, { perms: ['pay.manage'], scope: { scopeKind: 'org_unit', orgUnitId: unit } });
      for (const who of [member, scoped]) {
        await asUser(tx, { sub: who.u, tenant_id: t }, async () => {
          await expectDbError(tx, /pay\.manage required/, () => tx`select app.save_holiday('july', 'Independence', ${tx.json(FIXED)}, 'nearest_weekday', 8)`);
        });
      }
      let id = '';
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        id = (await tx<{ id: string }[]>`select app.save_holiday('july', 'Independence', ${tx.json(FIXED)}, 'nearest_weekday', 8) as id`)[0]!.id;
        // Same key updates in place.
        const again = (await tx<{ id: string }[]>`select app.save_holiday('july', 'Independence Day', ${tx.json(FIXED)}, 'next_weekday', 4) as id`)[0]!.id;
        expect(again).toBe(id);
      });
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        const rows = await tx<{ label: string; observed: string; hours: string }[]>`select label, observed, hours from holidays`;
        expect(rows).toEqual([{ label: 'Independence Day', observed: 'next_weekday', hours: '4.00' }]);
        await expectDbError(tx, /permission denied/, () => tx`update holidays set hours = 1`);
        await expectDbError(tx, /pay\.manage required/, () => tx`select app.set_holiday_archived(${id}, true)`);
      });
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        await tx`select app.set_holiday_archived(${id}, true)`;
      });
      expect((await tx`select archived_at is not null as a from holidays where id = ${id}`)[0]!.a).toBe(true);
      expect((await tx`select count(*)::int as n from audit_log where table_name = 'holidays' and record_id = ${id}`)[0]!.n).toBeGreaterThanOrEqual(3);
    });
  });

  it('rejects invalid date rules and hours', async () => {
    await withAdmin(async (tx) => {
      const { t, payroll } = await world(tx);
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        await expectDbError(tx, /not valid/, () => tx`select app.save_holiday('a', 'A', ${tx.json({ kind: 'fixed', month: 13, day: 1 })}, 'none', 8)`);
        await expectDbError(tx, /not valid/, () => tx`select app.save_holiday('a', 'A', ${tx.json({ kind: 'nth_weekday', month: 1, weekday: 1, nth: 6 })}, 'none', 8)`);
        await expectDbError(tx, /does not exist/, () => tx`select app.save_holiday('a', 'A', ${tx.json({ kind: 'fixed', month: 2, day: 30 })}, 'none', 8)`);
        await expectDbError(tx, /does not exist/, () => tx`select app.save_holiday('a', 'A', ${tx.json({ kind: 'explicit', date: '2027-02-30' })}, 'none', 8)`);
        await expectDbError(tx, /between 0 and 48/, () => tx`select app.save_holiday('a', 'A', ${tx.json(FIXED)}, 'none', 0)`);
        await tx`select app.save_holiday('a', 'A', ${tx.json({ kind: 'nth_weekday', month: 11, weekday: 4, nth: -1 })}, 'none', 8)`;
        await tx`select app.save_holiday('b', 'B', ${tx.json({ kind: 'fixed', month: 2, day: 29 })}, 'none', 8)`;
      });
    });
  });
});

describe('holiday elections', () => {
  it('a member chooses for themself only; payroll may choose for anyone; rows are append-only', async () => {
    await withAdmin(async (tx) => {
      const { t, payroll, member } = await world(tx);
      const other = await person(tx, t);
      const [h] = await tx<{ id: string }[]>`insert into holidays (tenant_id, key, label, rule, hours) values (${t}, 'h', 'H', ${tx.json(FIXED)}, 8) returning id`;
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        await tx`select app.elect_holiday(${member.m}, ${h!.id}, '2027-07-05', 'pay')`;
        await expectDbError(tx, /only choose for yourself/, () => tx`select app.elect_holiday(${other.m}, ${h!.id}, '2027-07-05', 'pay')`);
        await expectDbError(tx, /Choose pay or comp/, () => tx`select app.elect_holiday(${member.m}, ${h!.id}, '2027-07-05', 'cash')`);
        await expectDbError(tx, /permission denied/, () => tx`update holiday_elections set choice = 'comp'`);
      });
      await asUser(tx, { sub: other.u, tenant_id: t }, async () => {
        expect((await tx`select count(*)::int as n from holiday_elections`)[0]!.n).toBe(0);
      });
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        await tx`select app.elect_holiday(${other.m}, ${h!.id}, '2027-07-05', 'comp')`;
        expect((await tx`select count(*)::int as n from holiday_elections`)[0]!.n).toBe(2);
      });
    });
  });

  it('refuses a date in a closed pay period', async () => {
    await withAdmin(async (tx) => {
      const { t, payroll, member } = await world(tx);
      const [h] = await tx<{ id: string }[]>`insert into holidays (tenant_id, key, label, rule, hours) values (${t}, 'h', 'H', ${tx.json(FIXED)}, 8) returning id`;
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        await tx`select app.close_pay_period('2027-07-01', '2027-07-15', ${tx.json(SNAP)}, '[]'::jsonb)`;
      });
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        await expectDbError(tx, /pay period is closed/, () => tx`select app.elect_holiday(${member.m}, ${h!.id}, '2027-07-05', 'pay')`);
      });
    });
  });

  it('are isolated by department', async () => {
    await withAdmin(async (tx) => {
      const ins = async (t: string) => {
        const m = await createMember(tx, t);
        const [h] = await tx<{ id: string }[]>`insert into holidays (tenant_id, key, label, rule, hours) values (${t}, ${`h${m.slice(0, 4)}`}, 'H', ${tx.json(FIXED)}, 8) returning id`;
        return tx`insert into holiday_elections (tenant_id, member_id, holiday_id, observed_on, choice, made_on) values (${t}, ${m}, ${h!.id}, '2027-07-05', 'pay', '2027-07-01')`;
      };
      // Reading needs pay.view or being the member, so the isolation reader is given pay.view.
      const a = await createTenant(tx, 'Iso A');
      const b = await createTenant(tx, 'Iso B');
      await ins(a);
      await ins(b);
      const reader = await person(tx, a, { perms: ['pay.view'] });
      await asUser(tx, { sub: reader.u, tenant_id: a }, async () => {
        const rows = await tx<{ tenant_id: string }[]>`select distinct tenant_id from holiday_elections`;
        expect(rows.map((r) => r.tenant_id)).toEqual([a]);
        await expectDbError(tx, /permission denied/, () => tx`insert into holiday_elections (tenant_id, member_id, holiday_id, observed_on, choice, made_on) values (${b}, ${reader.m}, ${reader.m}, '2027-07-05', 'pay', '2027-07-01')`);
      });
    });
  });
});

describe('comp payout requests', () => {
  it('a member asks within their balance; payroll decides; the member can cancel', async () => {
    await withAdmin(async (tx) => {
      const { t, bank, payroll, member } = await world(tx);
      const other = await person(tx, t);
      await addLedger(tx, t, member.m, bank, 'earn', 20);
      let id = '';
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        await expectDbError(tx, /Only 20(\.00)? h are available/, () => tx`select app.request_comp_payout(${member.m}, 'comp_time', 25, null)`);
        id = (await tx<{ id: string }[]>`select app.request_comp_payout(${member.m}, 'comp_time', 12, 'Holiday spending') as id`)[0]!.id;
        // The open request counts against what is left.
        await expectDbError(tx, /Only 8(\.00)? h are available/, () => tx`select app.request_comp_payout(${member.m}, 'comp_time', 10, null)`);
        await expectDbError(tx, /only ask for your own/, () => tx`select app.request_comp_payout(${other.m}, 'comp_time', 1, null)`);
        await expectDbError(tx, /pay\.manage required/, () => tx`select app.decide_comp_payout(${id}, true, null)`);
        await expectDbError(tx, /permission denied/, () => tx`update comp_payout_requests set status = 'approved'`);
      });
      await asUser(tx, { sub: other.u, tenant_id: t }, async () => {
        expect((await tx`select count(*)::int as n from comp_payout_requests`)[0]!.n).toBe(0);
        await expectDbError(tx, /cannot be cancelled/, () => tx`select app.cancel_comp_payout(${id})`);
      });
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        await tx`select app.decide_comp_payout(${id}, true, 'ok')`;
        await expectDbError(tx, /not waiting/, () => tx`select app.decide_comp_payout(${id}, false, null)`);
      });
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        await tx`select app.cancel_comp_payout(${id})`;
        expect((await tx`select status from comp_payout_requests where id = ${id}`)[0]!.status).toBe('cancelled');
      });
    });
  });

  it('are isolated by department', async () => {
    await withAdmin(async (tx) => {
      const a = await createTenant(tx, 'Iso A');
      const b = await createTenant(tx, 'Iso B');
      for (const t of [a, b]) {
        const m = await createMember(tx, t);
        const bank = await createBank(tx, t, 'comp_time');
        await tx`insert into comp_payout_requests (tenant_id, member_id, bank_id, hours) values (${t}, ${m}, ${bank}, 1)`;
      }
      const reader = await person(tx, a, { perms: ['pay.view'] });
      await asUser(tx, { sub: reader.u, tenant_id: a }, async () => {
        expect((await tx<{ tenant_id: string }[]>`select distinct tenant_id from comp_payout_requests`).map((r) => r.tenant_id)).toEqual([a]);
      });
    });
  });
});

describe('close and reopen with payouts and expiries', () => {
  it('posts earn, payout and expire, marks the request paid, and reopening reverses all of it', async () => {
    await withAdmin(async (tx) => {
      const { t, bank, payroll, member } = await world(tx);
      await addLedger(tx, t, member.m, bank, 'earn', 30);
      let req = '';
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        req = (await tx<{ id: string }[]>`select app.request_comp_payout(${member.m}, 'comp_time', 10, null) as id`)[0]!.id;
      });
      await asUser(tx, { sub: payroll.u, tenant_id: t }, async () => {
        const postings = () => tx.json([
          { member_id: member.m, bank_key: 'comp_time', hours: 4 },
          { member_id: member.m, bank_key: 'comp_time', hours: 10, kind: 'payout', request_id: req },
          { member_id: member.m, bank_key: 'comp_time', hours: 3, kind: 'expire' },
        ]);
        // Not approved yet: the close is refused and leaves nothing behind.
        await expectDbError(tx, /not approved/, () => tx`select app.close_pay_period('2026-01-01', '2026-01-15', ${tx.json(SNAP)}, ${postings()})`);
        await tx`select app.decide_comp_payout(${req}, true, null)`;
        const [c] = await tx<{ id: string }[]>`select app.close_pay_period('2026-01-01', '2026-01-15', ${tx.json(SNAP)}, ${postings()}) as id`;
        expect(await balance(tx, member.m, bank)).toBe(30 + 4 - 10 - 3);
        expect((await tx`select status, paid_close_id from comp_payout_requests where id = ${req}`)[0]).toEqual({ status: 'paid', paid_close_id: c!.id });
        await expectDbError(tx, /cannot be cancelled/, () => tx`select app.cancel_comp_payout(${req})`);
        await expectDbError(tx, /unknown comp posting kind/, () => tx`select app.close_pay_period('2026-02-01', '2026-02-15', ${tx.json(SNAP)}, ${tx.json([{ member_id: member.m, bank_key: 'comp_time', hours: 1, kind: 'gift' }])})`);

        await tx`select app.reopen_pay_period(${c!.id}, 'Wrong payout amount')`;
        expect(await balance(tx, member.m, bank)).toBe(30);
        expect((await tx`select status, paid_close_id from comp_payout_requests where id = ${req}`)[0]).toEqual({ status: 'approved', paid_close_id: null });
        // Close again: the payout can be paid again under the new close.
        await tx`select app.close_pay_period('2026-01-01', '2026-01-15', ${tx.json(SNAP)}, ${tx.json([{ member_id: member.m, bank_key: 'comp_time', hours: 10, kind: 'payout', request_id: req }])})`;
      });
      const kinds = await tx<{ kind: string; hours: string }[]>`select kind, hours from leave_ledger where member_id = ${member.m} order by id`;
      expect(kinds.map((k) => [k.kind, Number(k.hours)])).toEqual([
        ['earn', 30], ['earn', 4], ['payout', -10], ['expire', -3], ['reversal', -4], ['reversal', 10], ['reversal', 3], ['payout', -10],
      ]);
    });
  });
});

describe('pay member facts', () => {
  it('gives pay viewers rank, roles and valid credentials; nothing to others', async () => {
    await withAdmin(async (tx) => {
      const { t, member } = await world(tx);
      const viewer = await person(tx, t, { perms: ['pay.view'] });
      const [rank] = await tx<{ id: string }[]>`insert into ranks (tenant_id, key, label, sort) values (${t}, 'lt', 'Lieutenant', 1) returning id`;
      await tx`update members set rank_id = ${rank!.id} where id = ${member.m}`;
      await grantRole(tx, t, member.m, await createRole(tx, t, 'fto', []));
      const [ct] = await tx<{ id: string }[]>`insert into credential_types (tenant_id, key, label, validity) values (${t}, 'cc', 'Critical care', '{"kind":"none"}') returning id`;
      const [old] = await tx<{ id: string }[]>`insert into credential_types (tenant_id, key, label, validity) values (${t}, 'old', 'Old', '{"kind":"none"}') returning id`;
      await tx`insert into member_credentials (tenant_id, member_id, type_id, issued_on, expires_on)
               values (${t}, ${member.m}, ${ct!.id}, '2020-01-01', null), (${t}, ${member.m}, ${old!.id}, '2020-01-01', '2021-01-01')`;
      await asUser(tx, { sub: viewer.u, tenant_id: t }, async () => {
        const [f] = await tx<{ rank_key: string; role_keys: string[]; credential_keys: string[] }[]>`select * from app.pay_member_facts(${[member.m]}::uuid[], current_date)`;
        expect(f).toMatchObject({ rank_key: 'lt', role_keys: ['fto'], credential_keys: ['cc'] });
      });
      await asUser(tx, { sub: member.u, tenant_id: t }, async () => {
        expect(await tx`select * from app.pay_member_facts(${[member.m]}::uuid[], current_date)`).toHaveLength(0);
      });
    });
  });
});
