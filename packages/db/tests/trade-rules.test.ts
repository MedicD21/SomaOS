import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { addLedger, createBank, createMember, createOrgUnit, createRole, createSeat, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, opts: { perms?: string[]; scope?: Parameters<typeof grantRole>[4]; first?: string } = {}) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u, first: opts.first });
  if (opts.perms?.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, opts.perms), opts.scope);
  return { u, m };
}

/** An assignment starting `hours` hours from now, lasting `len` hours. */
async function shiftAt(tx: Tx, t: string, member: string, seat: string, hours: number, len = 24, type = 'regular') {
  const [r] = await tx<{ id: string }[]>`
    insert into shift_assignments (tenant_id, member_id, seat_id, during, type, source)
    values (${t}, ${member}, ${seat}, tstzrange(now() + make_interval(hours => ${hours}), now() + make_interval(hours => ${hours + len})),
            ${type}, 'manual') returning id`;
  return r!.id;
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const s1 = await createOrgUnit(tx, t, 'Station 1');
  const s2 = await createOrgUnit(tx, t, 'Station 2');
  const seat1 = await createSeat(tx, t, s1, 'S1 seat');
  const seat2 = await createSeat(tx, t, s2, 'S2 seat');
  const sick = await createBank(tx, t, 'sick');
  const personal = await createBank(tx, t, 'personal');
  const vacation = await createBank(tx, t, 'vacation');
  const a = await person(tx, t, { perms: ['scheduling.trade.request'], first: 'Ana' });
  const b = await person(tx, t, { perms: ['scheduling.trade.request'], first: 'Ben' });
  const admin = await person(tx, t, { perms: ['scheduling.config.manage'] });
  const officer = await person(tx, t, { perms: ['scheduling.roster.edit'] });
  const officer1 = await person(tx, t, { perms: ['scheduling.roster.edit'], scope: { scopeKind: 'org_unit', orgUnitId: s1 } });
  const officer2 = await person(tx, t, { perms: ['scheduling.roster.edit'], scope: { scopeKind: 'org_unit', orgUnitId: s2 } });
  const mine = await shiftAt(tx, t, a.m, seat1, 24 * 10);
  const theirs = await shiftAt(tx, t, b.m, seat2, 24 * 12);
  return { t, s1, s2, seat1, seat2, sick, personal, vacation, a, b, admin, officer, officer1, officer2, mine, theirs };
}
type W = Awaited<ReturnType<typeof world>>;

const as = <T>(tx: Tx, w: { t: string }, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);
const OFF = { eligibility: null, paybackMaxDays: null, maxContinuousHours: null, vehicleWarningHours: null, unforeseen: null,
  regularScheduleOnly: false, noShow: { bankId: null, charge: 'absent_for', bar: null }, tradeHoursCountTowardOvertime: false };
type Rules = typeof OFF | Record<string, unknown>;
const save = (tx: Tx, rules: Rules) => tx`select app.save_trade_rules(${tx.json(rules as never)})`;
const setRules = (tx: Tx, w: W, rules: Partial<Record<keyof typeof OFF, unknown>>) => as(tx, w, w.admin, () => save(tx, { ...OFF, ...rules }));
const propose = async (tx: Tx, mine: string, theirs: string) =>
  (await tx<{ id: string }[]>`select app.request_trade(${mine}, ${theirs}, null) as id`)[0]!.id;

describe('saving trade rules', () => {
  it('needs department-wide scheduling.config.manage and reads back as one document', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /scheduling\.config\.manage required/, () => save(tx, OFF));
      });
      const rules = { ...OFF, eligibility: { bankIds: [w.sick, w.personal], minHours: 48 }, paybackMaxDays: 90, maxContinuousHours: 48,
        vehicleWarningHours: 24, unforeseen: { withinHours: 24, max: 2, months: 6, notifyDutyOfficer: true }, regularScheduleOnly: true,
        noShow: { bankId: w.sick, charge: 'absent_for', bar: { count: 2, windowMonths: 12, barMonths: 12 } }, tradeHoursCountTowardOvertime: false };
      await as(tx, w, w.admin, async () => {
        await save(tx, rules);
        const [d] = await tx<{ doc: typeof rules }[]>`select app.trade_rules_doc() as doc`;
        expect({ ...d!.doc, eligibility: { ...d!.doc.eligibility!, bankIds: [...d!.doc.eligibility!.bankIds].sort() } })
          .toEqual({ ...rules, eligibility: { bankIds: [w.sick, w.personal].sort(), minHours: 48 } });
        // Turning a rule off and narrowing the banks.
        await save(tx, { ...rules, eligibility: { bankIds: [w.personal], minHours: 24 }, paybackMaxDays: null });
        const [d2] = await tx<{ doc: typeof rules }[]>`select app.trade_rules_doc() as doc`;
        expect(d2!.doc.eligibility).toEqual({ bankIds: [w.personal], minHours: 24 });
        expect(d2!.doc.paybackMaxDays).toBeNull();
      });
      // Every change is audited; removed banks are kept, not deleted.
      expect((await tx`select 1 from audit_log where table_name = 'trade_rules' and tenant_id = ${w.t}`).length).toBe(2);
      expect((await tx`select included from trade_rule_banks where tenant_id = ${w.t} and bank_id = ${w.sick}`)[0]!.included).toBe(false);
    });
  });

  it('rejects another department\'s bank, an empty bank list and incomplete limits', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const other = await world(tx);
      await as(tx, w, w.admin, async () => {
        await expectDbError(tx, /Trade rules: unknown leave bank/, () => save(tx, { ...OFF, eligibility: { bankIds: [other.sick], minHours: 10 } }));
        await expectDbError(tx, /Trade rules: unknown leave bank/, () => save(tx, { ...OFF, noShow: { bankId: other.sick, charge: 'no_show', bar: null } }));
        await expectDbError(tx, /Trade rules: choose at least one leave bank/, () => save(tx, { ...OFF, eligibility: { bankIds: [], minHours: 10 } }));
        await expectDbError(tx, /Trade rules: /, () => save(tx, { ...OFF, unforeseen: { withinHours: 24, max: null, months: 6, notifyDutyOfficer: true } }));
        await expectDbError(tx, /Trade rules: /, () => save(tx, { ...OFF, noShow: { bankId: null, charge: 'whoever', bar: null } }));
      });
    });
  });

  it('is isolated by tenant and has no direct writes', async () => {
    await withAdmin(async (tx) => {
      const a = await world(tx);
      const b = await world(tx);
      await setRules(tx, a, { eligibility: { bankIds: [a.sick], minHours: 1 } });
      await setRules(tx, b, { eligibility: { bankIds: [b.sick], minHours: 1 } });
      await as(tx, a, a.a, async () => {
        for (const table of ['trade_rules', 'trade_rule_banks']) {
          const rows = await tx<{ tenant_id: string }[]>`select distinct tenant_id from ${tx(table)}`;
          expect(rows.map((r) => r.tenant_id)).toEqual([a.t]);
        }
        await expectDbError(tx, /permission denied/, () => tx`update trade_rules set payback_max_days = 1`);
        await expectDbError(tx, /permission denied/, () => tx`insert into trade_no_shows (tenant_id) values (${a.t})`);
      });
    });
  });
});

describe('rules enforced when a trade is requested or accepted', () => {
  it('no rules: trades behave as before', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.a, () => propose(tx, w.mine, w.theirs));
    });
  });

  it('eligibility: a minimum balance across the chosen banks, for both members', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { eligibility: { bankIds: [w.sick, w.personal], minHours: 48 } });
      await addLedger(tx, w.t, w.a.m, w.sick, 'earn', 30);
      await addLedger(tx, w.t, w.a.m, w.vacation, 'earn', 500);          // not a chosen bank
      await addLedger(tx, w.t, w.b.m, w.sick, 'earn', 100);
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ana Medic has 30 h in personal and sick; trading needs at least 48 h/, () => propose(tx, w.mine, w.theirs));
      });
      await addLedger(tx, w.t, w.a.m, w.personal, 'earn', 18);
      let id = '';
      await as(tx, w, w.a, async () => { id = await propose(tx, w.mine, w.theirs); });
      // The counterparty's balance drops before they accept: refused at accept, without showing their hours to others.
      await addLedger(tx, w.t, w.b.m, w.sick, 'use', -90);
      await as(tx, w, w.b, async () => {
        await expectDbError(tx, /Trade rule: Ben Medic has 10 h/, () => tx`select app.respond_trade(${id}, true)`);
      });
      const other = await shiftAt(tx, w.t, w.a.m, w.seat1, 24 * 20);
      const benShift = await shiftAt(tx, w.t, w.b.m, w.seat2, 24 * 22);
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ben Medic is not eligible to trade right now/, () => propose(tx, other, benShift));
      });
    });
  });

  it('payback window between the two shift dates', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { paybackMaxDays: 1 });
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: The two shifts are 2 days apart; trades must be paid back within 1 day/, () => propose(tx, w.mine, w.theirs));
      });
      await setRules(tx, w, { paybackMaxDays: 2 });
      await as(tx, w, w.a, () => propose(tx, w.mine, w.theirs));
    });
  });

  it('continuous hours: a back-to-back trade over the cap is refused', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { maxContinuousHours: 36 });
      // Ana already works day 11; taking Ben's day 12 shift makes 48 h in a row.
      await shiftAt(tx, w.t, w.a.m, w.seat1, 24 * 11);
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ana Medic would work 48 h in a row with this trade; the limit is 36 h/, () => propose(tx, w.mine, w.theirs));
      });
      await setRules(tx, w, { maxContinuousHours: 48, vehicleWarningHours: 24 });
      await as(tx, w, w.a, () => propose(tx, w.mine, w.theirs));          // the vehicle rule only warns
    });
  });

  it('only shifts on the normal schedule when the rule is on', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { regularScheduleOnly: true });
      const ot = await shiftAt(tx, w.t, w.b.m, w.seat2, 24 * 14, 24, 'overtime');
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ben Medic's shift on .* is overtime, not the normal schedule/, () => propose(tx, w.mine, ot));
        await propose(tx, w.mine, w.theirs);
      });
    });
  });

  it('same-day trades: limited per rolling window, and the duty officer is notified', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { unforeseen: { withinHours: 24, max: 1, months: 6, notifyDutyOfficer: true } });
      const soon = await shiftAt(tx, w.t, w.a.m, w.seat1, 5);
      let id = '';
      await as(tx, w, w.a, async () => { id = await propose(tx, soon, w.theirs); });
      const [t] = await tx<{ requester_unforeseen: boolean; counterparty_unforeseen: boolean; duty_officer_notified_at: Date | null }[]>`
        select requester_unforeseen, counterparty_unforeseen, duty_officer_notified_at from shift_trades where id = ${id}`;
      expect(t!.requester_unforeseen).toBe(true);
      expect(t!.counterparty_unforeseen).toBe(false);
      expect(t!.duty_officer_notified_at).not.toBeNull();
      // Officers over Station 1 (Ana's shift) hear about it; Station 2's officer does not.
      const told = async (m: string) => (await tx`select 1 from notifications where member_id = ${m} and title = 'Same-day shift trade'`).length;
      expect(await told(w.officer.m)).toBe(1);
      expect(await told(w.officer1.m)).toBe(1);
      expect(await told(w.officer2.m)).toBe(0);
      // A second same-day trade within six months is refused.
      const soon2 = await shiftAt(tx, w.t, w.a.m, w.seat1, 1, 3);
      const later = await shiftAt(tx, w.t, w.b.m, w.seat2, 24 * 30);
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ana Medic has already made 1 same-day trade in the last 6 months; the limit is 1/, () => propose(tx, soon2, later));
      });
      // A withdrawn same-day trade does not count.
      await as(tx, w, w.a, () => tx`select app.cancel_trade(${id})`);
      await as(tx, w, w.a, () => propose(tx, soon2, later));
    });
  });
});

describe('no-shows', () => {
  async function approved(tx: Tx, w: W, mine: string, theirs: string) {
    let id = '';
    await as(tx, w, w.a, async () => { id = await propose(tx, mine, theirs); });
    await as(tx, w, w.b, () => tx`select app.respond_trade(${id}, true)`);
    await as(tx, w, w.officer, () => tx`select app.decide_trade(${id}, true, null, null)`);
    return id;
  }
  // Move an assignment into the past (the shift has happened).
  const happened = (tx: Tx, a: string, daysAgo: number) =>
    tx`update shift_assignments set during = tstzrange(now() - make_interval(days => ${daysAgo}), now() - make_interval(days => ${daysAgo}) + interval '24 hours') where id = ${a}`;
  const record = (tx: Tx, trade: string, a: string) =>
    tx<{ id: string }[]>`select app.record_trade_no_show(${trade}, ${a}, 'Did not report for duty') as id`.then((r) => r[0]!.id);

  it('charges the chosen bank, unpaid, and bars trading after N no-shows in the window', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { noShow: { bankId: w.sick, charge: 'absent_for', bar: { count: 2, windowMonths: 12, barMonths: 12 } } });
      const t1 = await approved(tx, w, w.mine, w.theirs);
      // Ben now works Ana's shift (w.mine) and does not show up.
      await as(tx, w, w.officer, async () => {
        await expectDbError(tx, /No-show: the shift has not started yet/, () => record(tx, t1, w.mine));
      });
      await happened(tx, w.mine, 30);
      await as(tx, w, w.officer2, async () => {
        await expectDbError(tx, /No-show: not in your scope/, () => record(tx, t1, w.mine));
      });
      let n1 = '';
      await as(tx, w, w.officer1, async () => {
        await expectDbError(tx, /No-show: explain/, () => tx`select app.record_trade_no_show(${t1}, ${w.mine}, 'x')`);
        n1 = await record(tx, t1, w.mine);
        await expectDbError(tx, /No-show: already recorded/, () => record(tx, t1, w.mine));
      });
      const [ns] = await tx<{ member_id: string; charged_member_id: string; hours: string }[]>`
        select member_id, charged_member_id, hours from trade_no_shows where id = ${n1}`;
      expect(ns).toEqual({ member_id: w.b.m, charged_member_id: w.a.m, hours: '24.00' });
      const ledger = await tx<{ hours: string; note: string }[]>`select hours, note from leave_ledger where member_id = ${w.a.m} and bank_id = ${w.sick}`;
      expect(ledger.map((l) => l.hours)).toEqual(['-24.00']);
      expect(ledger[0]!.note).toMatch(/unpaid/);

      // A second no-show by Ben within 12 months bars him.
      const m2 = await shiftAt(tx, w.t, w.a.m, w.seat1, 24 * 40);
      const t2s = await shiftAt(tx, w.t, w.b.m, w.seat2, 24 * 41);
      const t2 = await approved(tx, w, m2, t2s);
      await happened(tx, m2, 10);
      await as(tx, w, w.officer, () => record(tx, t2, m2));
      const m3 = await shiftAt(tx, w.t, w.a.m, w.seat1, 24 * 50);
      const b3 = await shiftAt(tx, w.t, w.b.m, w.seat2, 24 * 51);
      await as(tx, w, w.b, async () => {
        await expectDbError(tx, /Trade rule: Ben Medic may not trade until/, () => propose(tx, b3, m3));
      });
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /Trade rule: Ben Medic may not trade right now/, () => propose(tx, m3, b3));
      });
      // Voiding a no-show reverses the charge and lifts the bar.
      await as(tx, w, w.officer, async () => {
        await expectDbError(tx, /No-show: explain/, () => tx`select app.void_trade_no_show(${n1}, '')`);
        await tx`select app.void_trade_no_show(${n1}, 'Recorded against the wrong member')`;
        await expectDbError(tx, /No-show: already voided/, () => tx`select app.void_trade_no_show(${n1}, 'Recorded twice by mistake')`);
      });
      const [bal] = await tx<{ s: string }[]>`select sum(hours)::text as s from leave_ledger where member_id = ${w.a.m} and bank_id = ${w.sick}`;
      expect(Number(bal!.s)).toBe(-24); // the second no-show's charge remains
      await as(tx, w, w.b, () => propose(tx, b3, m3));
    });
  });

  it('can charge the member who did not show instead', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await setRules(tx, w, { noShow: { bankId: w.sick, charge: 'no_show', bar: null } });
      const t1 = await approved(tx, w, w.mine, w.theirs);
      await happened(tx, w.mine, 3);
      await as(tx, w, w.officer, () => record(tx, t1, w.mine));
      expect((await tx`select 1 from leave_ledger where member_id = ${w.b.m} and bank_id = ${w.sick} and hours = -24`).length).toBe(1);
      expect((await tx`select 1 from leave_ledger where member_id = ${w.a.m}`).length).toBe(0);
    });
  });
});

describe('preview', () => {
  it('explains each rule for draft rules, writes nothing, and needs scheduling.config.manage', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await addLedger(tx, w.t, w.a.m, w.sick, 'earn', 60);
      const draft = { ...OFF, eligibility: { bankIds: [w.sick], minHours: 48 }, paybackMaxDays: 1, vehicleWarningHours: 12, maxContinuousHours: 48 };
      await as(tx, w, w.a, async () => {
        await expectDbError(tx, /scheduling\.config\.manage required/, () => tx`select * from app.preview_trade_rules(${w.mine}, ${w.theirs}, ${tx.json(draft as never)})`);
      });
      await as(tx, w, w.admin, async () => {
        const before = await tx`select count(*)::int as n from shift_trades`;
        const rows = await tx<{ rule: string; severity: string; ok: boolean; message: string }[]>`
          select rule, severity, ok, message from app.preview_trade_rules(${w.mine}, ${w.theirs}, ${tx.json(draft as never)}) order by seq`;
        expect(rows.find((r) => r.rule === 'payback')).toMatchObject({ ok: false, severity: 'block' });
        expect(rows.filter((r) => r.rule === 'eligibility').map((r) => r.ok)).toEqual([true, false]);
        expect(rows.find((r) => r.rule === 'eligibility' && !r.ok)!.message).toMatch(/Ben Medic has 0 h in sick/);
        expect(rows.filter((r) => r.rule === 'vehicle').every((r) => r.severity === 'warn' && !r.ok)).toBe(true);
        expect(rows.filter((r) => r.rule === 'continuous_hours').every((r) => r.ok)).toBe(true);
        expect(await tx`select count(*)::int as n from shift_trades`).toEqual(before);
      });
    });
  });
});
