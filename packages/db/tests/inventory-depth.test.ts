import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createMember, createOrgUnit, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, perms: string[], scope?: Parameters<typeof grantRole>[4]) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (perms.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, perms), scope);
  return { u, m };
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const s1 = await createOrgUnit(tx, t, 'Station 1');
  const s2 = await createOrgUnit(tx, t, 'Station 2');
  const [type] = await tx<{ id: string }[]>`insert into asset_types (tenant_id, key, label, category) values (${t}, 'ambulance', 'Ambulance', 'apparatus') returning id`;
  const [medic1] = await tx<{ id: string }[]>`insert into assets (tenant_id, type_id, name, org_unit_id) values (${t}, ${type!.id}, 'Medic 1', ${s1}) returning id`;
  const [medic2] = await tx<{ id: string }[]>`insert into assets (tenant_id, type_id, name, org_unit_id) values (${t}, ${type!.id}, 'Medic 2', ${s2}) returning id`;
  const [gauze] = await tx<{ id: string }[]>`insert into items (tenant_id, name, unit) values (${t}, 'Gauze 4x4', 'pack') returning id`;
  const [n95] = await tx<{ id: string }[]>`insert into items (tenant_id, name, unit) values (${t}, 'N95 mask', 'each') returning id`;
  const logistics = await person(tx, t, ['inventory.stock.manage', 'inventory.stock.view', 'inventory.check.manage', 'inventory.asset.manage', 'inventory.asset.event', 'inventory.asset.view']);
  const crew1 = await person(tx, t, ['inventory.check.perform', 'inventory.asset.view', 'inventory.stock.use', 'inventory.asset.event'], { scopeKind: 'org_unit', orgUnitId: s1 });
  const crew2 = await person(tx, t, ['inventory.check.perform', 'inventory.asset.view'], { scopeKind: 'org_unit', orgUnitId: s2 });
  const officer1 = await person(tx, t, ['inventory.stock.manage', 'inventory.check.manage'], { scopeKind: 'org_unit', orgUnitId: s1 });
  const nobody = await person(tx, t, []);
  return { t, s1, s2, type: type!.id, medic1: medic1!.id, medic2: medic2!.id, gauze: gauze!.id, n95: n95!.id, logistics, crew1, crew2, officer1, nobody };
}
type W = Awaited<ReturnType<typeof world>>;
const as = <T>(tx: Tx, w: W, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);
const one = async <T>(q: Promise<T[]>) => (await q)[0]!;

async function cabinet(tx: Tx, w: W, key = 'cab_a') {
  const { id } = await one(tx<{ id: string }[]>`select app.save_cabinet_type(null, ${key}, 'Cabinet A', ${tx.json([{ item: w.gauze, par: 4 }, { item: w.n95, par: 3 }] as never)}) as id`);
  await tx`select app.set_unit_type_cabinets(${w.type}, ${[id]}::uuid[])`;
  return id;
}

describe('cabinet types and PAR', () => {
  it('only department-wide stock managers configure cabinets; contents are validated; removed items are archived', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      for (const who of [w.crew1, w.officer1, w.nobody]) {
        await as(tx, w, who, async () => {
          await expectDbError(tx, /department-wide inventory\.stock\.manage required/, () => tx`select app.save_cabinet_type(null, 'x', 'X', '[]')`);
        });
      }
      await as(tx, w, w.logistics, async () => {
        await expectDbError(tx, /PAR above zero/, () => tx`select app.save_cabinet_type(null, 'x', 'X', ${tx.json([{ item: w.gauze, par: 0 }] as never)})`);
        await expectDbError(tx, /listed twice/, () => tx`select app.save_cabinet_type(null, 'x', 'X', ${tx.json([{ item: w.gauze, par: 1 }, { item: w.gauze, par: 2 }] as never)})`);
        await expectDbError(tx, /Unknown item/, () => tx`select app.save_cabinet_type(null, 'x', 'X', ${tx.json([{ item: crypto.randomUUID(), par: 1 }] as never)})`);
        const id = await cabinet(tx, w);
        await tx`select app.save_cabinet_type(${id}, null, 'Cabinet A (front)', ${tx.json([{ item: w.gauze, par: 6 }] as never)})`;
        const rows = await tx<{ item_id: string; par: string; archived: boolean }[]>`
          select item_id, par, archived_at is not null as archived from cabinet_type_items where cabinet_type_id = ${id} order by par`;
        expect(rows.map((r) => [r.item_id, Number(r.par), r.archived])).toEqual([[w.n95, 3, true], [w.gauze, 6, false]]);
        await expectDbError(tx, /permission denied/, () => tx`insert into cabinet_types (tenant_id, key, label) values (${w.t}, 'y', 'Y')`);
        await expectDbError(tx, /permission denied/, () => tx`update cabinet_type_items set par = 1`);
      });
    });
  });
});

describe('cabinet checks', () => {
  it('records on hand, expiry and lot; shortfalls become one supply request; writes a check event', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let cab = '';
      await as(tx, w, w.logistics, async () => { cab = await cabinet(tx, w); });
      const lines = [
        { item: w.gauze, on_hand: 1, expires_on: '2027-03-01', lot: 'L123' },
        { item: w.n95, on_hand: 3 },
      ];
      await as(tx, w, w.crew2, async () => {
        await expectDbError(tx, /cannot complete checks/, () => tx`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json(lines as never)}, null)`);
      });
      let countId = '';
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /Count every item once: N95/, () => tx`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json([lines[0]] as never)}, null)`);
        await expectDbError(tx, /expiry date/, () => tx`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json([{ ...lines[0], expires_on: 'soon' }, lines[1]] as never)}, null)`);
        await expectDbError(tx, /zero or more/, () => tx`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json([{ ...lines[0], on_hand: -1 }, lines[1]] as never)}, null)`);
        countId = (await one(tx<{ id: string }[]>`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json(lines as never)}, 'restock please') as id`)).id;
      });
      const count = await one(tx<{ short_count: number; supply_request_id: string; performed_by: string; org_unit_id: string }[]>`
        select short_count, supply_request_id, performed_by, org_unit_id from stock_counts where id = ${countId}`);
      expect(count).toMatchObject({ short_count: 1, performed_by: w.crew1.m, org_unit_id: w.s1 });
      const line = await one(tx<{ on_hand: string; expires_on: string; lot: string }[]>`
        select on_hand, to_char(expires_on, 'YYYY-MM-DD') as expires_on, lot from stock_count_lines where count_id = ${countId} and item_id = ${w.gauze}`);
      expect([Number(line.on_hand), line.expires_on, line.lot]).toEqual([1, '2027-03-01', 'L123']);
      const req = await tx<{ item_id: string; quantity: string }[]>`select item_id, quantity from supply_request_lines where request_id = ${count.supply_request_id}`;
      expect(req.map((r) => [r.item_id, Number(r.quantity)])).toEqual([[w.gauze, 3]]);
      const ev = await tx<{ data: { count_id: string } }[]>`select data from asset_events where asset_id = ${w.medic1} and kind = 'check'`;
      expect(ev.map((e) => e.data.count_id)).toEqual([countId]);
      // Append-only.
      await expectDbError(tx, /append-only/, () => tx`update stock_counts set note = 'x' where id = ${countId}`);
      await expectDbError(tx, /append-only/, () => tx`delete from stock_count_lines where count_id = ${countId}`);
      await expectDbError(tx, /append-only/, () => tx`delete from supply_request_lines`);
    });
  });

  it('refuses a cabinet the unit type does not carry; a full count opens no request', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let cab = '';
      let other = '';
      await as(tx, w, w.logistics, async () => {
        cab = await cabinet(tx, w);
        other = (await one(tx<{ id: string }[]>`select app.save_cabinet_type(null, 'cab_b', 'Cabinet B', ${tx.json([{ item: w.gauze, par: 1 }] as never)}) as id`)).id;
      });
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /does not carry that cabinet/, () => tx`select app.record_cabinet_check(${w.medic1}, ${other}, ${tx.json([{ item: w.gauze, on_hand: 1 }] as never)}, null)`);
        const { id } = await one(tx<{ id: string }[]>`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json([{ item: w.gauze, on_hand: 4 }, { item: w.n95, on_hand: 5 }] as never)}, null) as id`);
        expect(await one(tx<{ supply_request_id: string | null }[]>`select supply_request_id from stock_counts where id = ${id}`)).toEqual({ supply_request_id: null });
      });
    });
  });
});

describe('supply requests', () => {
  it('are closed by a stock manager at the unit; cancelling needs a reason; members request by hand', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let req = '';
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /at least one item/, () => tx`select app.request_supplies(${w.s1}, '[]', null)`);
        req = (await one(tx<{ id: string }[]>`select app.request_supplies(${w.s1}, ${tx.json([{ item: w.n95, quantity: 10 }] as never)}, 'for the fair') as id`)).id;
        await expectDbError(tx, /cannot close this supply request/, () => tx`select app.close_supply_request(${req}, 'filled', null)`);
      });
      await as(tx, w, w.crew2, async () => {
        await expectDbError(tx, /cannot request supplies here/, () => tx`select app.request_supplies(${w.s1}, ${tx.json([{ item: w.n95, quantity: 1 }] as never)}, null)`);
      });
      await as(tx, w, w.officer1, async () => {
        await expectDbError(tx, /Explain why/, () => tx`select app.close_supply_request(${req}, 'cancelled', null)`);
        await tx`select app.close_supply_request(${req}, 'filled', null)`;
        await expectDbError(tx, /already filled/, () => tx`select app.close_supply_request(${req}, 'cancelled', 'changed mind')`);
      });
      const r = await one(tx<{ status: string; closed_by: string; note: string }[]>`select status, closed_by, note from supply_requests where id = ${req}`);
      expect(r).toEqual({ status: 'filled', closed_by: w.officer1.m, note: 'for the fair' });
    });
  });
});

describe('kits', () => {
  async function kitType(tx: Tx, w: W, flags: { track: boolean; seal: boolean; inspect: boolean }) {
    return (await one(tx<{ id: string }[]>`
      select app.save_kit_type(null, ${`kit_${crypto.randomUUID().slice(0, 6)}`}, 'Airway bag', ${flags.track}, ${flags.seal}, ${flags.inspect},
        ${tx.json([{ item: w.gauze, par: 2 }] as never)}) as id`)).id;
  }

  it('enforce track-id and seal on creation; assignment moves between unit, person and stock with events', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.logistics, async () => {
        const kt = await kitType(tx, w, { track: true, seal: true, inspect: true });
        await expectDbError(tx, /tracked by ID/, () => tx`select app.create_kit(${kt}, null, ${w.medic1}, null, 'S1')`);
        await expectDbError(tx, /seal number/, () => tx`select app.create_kit(${kt}, 'AB-1', ${w.medic1}, null, null)`);
        await expectDbError(tx, /not both/, () => tx`select app.create_kit(${kt}, 'AB-1', ${w.medic1}, ${w.crew1.m}, 'S1')`);
        const { id } = await one(tx<{ id: string }[]>`select app.create_kit(${kt}, 'AB-1', ${w.medic1}, null, 'S1') as id`);
        await expectDbError(tx, /duplicate key/, () => tx`select app.create_kit(${kt}, 'AB-1', null, null, 'S2')`);
        await tx`select app.assign_kit(${id}, null, ${w.crew1.m}, 'bike team')`;
        await expectDbError(tx, /already there/, () => tx`select app.assign_kit(${id}, null, ${w.crew1.m}, null)`);
        await tx`select app.assign_kit(${id}, ${w.medic2}, null, null)`;
        const ev = await tx<{ kind: string }[]>`select kind from kit_events where kit_id = ${id} order by occurred_at`;
        expect(ev.map((e) => e.kind)).toEqual(['created', 'assigned', 'assigned']);
        void id;
        await expectDbError(tx, /permission denied/, () => tx`delete from kit_events where kit_id = ${id}`);
      });
    });
  });

  it('a station officer cannot move a kit off another station', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let kit = '';
      await as(tx, w, w.logistics, async () => {
        const kt = await kitType(tx, w, { track: false, seal: false, inspect: true });
        kit = (await one(tx<{ id: string }[]>`select app.create_kit(${kt}, null, ${w.medic2}, null, null) as id`)).id;
      });
      await as(tx, w, w.officer1, async () => {
        await expectDbError(tx, /cannot move this kit/, () => tx`select app.assign_kit(${kit}, ${w.medic1}, null, null)`);
      });
    });
  });

  it('inspect counts contents and reseals; verify checks presence and the seal; the assigned member may check their own kit', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let sealed = '';
      let verifyOnly = '';
      let personal = '';
      await as(tx, w, w.logistics, async () => {
        const kt = await kitType(tx, w, { track: false, seal: true, inspect: true });
        const vt = await kitType(tx, w, { track: false, seal: false, inspect: false });
        sealed = (await one(tx<{ id: string }[]>`select app.create_kit(${kt}, null, ${w.medic1}, null, 'S100') as id`)).id;
        verifyOnly = (await one(tx<{ id: string }[]>`select app.create_kit(${vt}, null, ${w.medic1}, null, null) as id`)).id;
        personal = (await one(tx<{ id: string }[]>`select app.create_kit(${vt}, null, null, ${w.crew2.m}, null) as id`)).id;
      });
      await as(tx, w, w.crew2, async () => {
        await expectDbError(tx, /cannot verify this kit/, () => tx`select app.verify_kit(${sealed}, 'S100', null)`);
        await tx`select app.verify_kit(${personal}, null, null)`;
      });
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /cannot verify this kit/, () => tx`select app.verify_kit(${personal}, null, null)`);
        await expectDbError(tx, /does not match/, () => tx`select app.verify_kit(${sealed}, 'S999', null)`);
        await tx`select app.verify_kit(${sealed}, 'S100', null)`;
        await expectDbError(tx, /verified only/, () => tx`select app.inspect_kit(${verifyOnly}, '[]', null, null)`);
        await expectDbError(tx, /new seal number/, () => tx`select app.inspect_kit(${sealed}, ${tx.json([{ item: w.gauze, on_hand: 0 }] as never)}, null, null)`);
        const { id } = await one(tx<{ id: string }[]>`select app.inspect_kit(${sealed}, ${tx.json([{ item: w.gauze, on_hand: 0 }] as never)}, 'S101', null) as id`);
        const c = await one(tx<{ kind: string; short_count: number; supply_request_id: string | null }[]>`select kind, short_count, supply_request_id from stock_counts where id = ${id}`);
        expect(c.kind).toBe('kit');
        expect(c.short_count).toBe(1);
        expect(c.supply_request_id).not.toBeNull();
        await tx`select app.verify_kit(${sealed}, 'S101', null)`;
      });
      expect(await one(tx<{ seal_number: string }[]>`select seal_number from kits where id = ${sealed}`)).toEqual({ seal_number: 'S101' });
    });
  });
});

describe('multiple-choice checklist items', () => {
  const FUEL = {
    key: 'fuel', label: 'Fuel', kind: 'choice', required: true,
    options: [
      { key: 'full', label: 'Full', result: 'pass' },
      { key: 'half', label: '1/2 (refuel)', result: 'warn' },
      { key: 'low', label: 'Below 1/2', result: 'fail', requires_comment: true },
    ],
  };

  it('validates options', async () => {
    await withAdmin(async (tx) => {
      const ok = await one(tx<{ v: boolean }[]>`select app.valid_checklist_items(${tx.json([FUEL] as never)}) as v`);
      expect(ok.v).toBe(true);
      const bad = [
        { ...FUEL, options: [FUEL.options[0]] },
        { ...FUEL, options: [FUEL.options[0], { ...FUEL.options[1], result: 'maybe' }] },
        { ...FUEL, options: [FUEL.options[0], { ...FUEL.options[1], key: 'full' }] },
        { key: 'x', label: 'X', kind: 'pass_fail', options: FUEL.options },
      ];
      for (const b of bad) {
        expect((await one(tx<{ v: boolean }[]>`select app.valid_checklist_items(${tx.json([b] as never)}) as v`)).v, JSON.stringify(b)).toBe(false);
      }
    });
  });

  it('counts warn and fail, and requires a comment on options that ask for one', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let tpl = '';
      await as(tx, w, w.logistics, async () => {
        tpl = (await one(tx<{ id: string }[]>`select app.save_checklist_template('daily', 'Daily', null, ${tx.json([FUEL, { key: 'tires', label: 'Tires', kind: 'pass_fail', required: true }] as never)}, true) as id`)).id;
      });
      const complete = (answers: object) => tx<{ id: string }[]>`select app.complete_checklist(${tpl}, ${w.medic1}, ${tx.json(answers as never)}, null) as id`;
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /Choose one of the options: Fuel/, () => complete({ fuel: 'empty', tires: 'pass' }));
        await expectDbError(tx, /Add a comment for "Below 1\/2": Fuel/, () => complete({ fuel: { choice: 'low' }, tires: 'pass' }));
        const a = (await one(complete({ fuel: 'half', tires: 'pass' }))).id;
        const b = (await one(complete({ fuel: { choice: 'low', comment: 'Captain notified' }, tires: 'fail' }))).id;
        const rows = await tx<{ id: string; failed_count: number; warn_count: number }[]>`select id, failed_count, warn_count from checklist_completions where id in (${a}, ${b})`;
        expect(Object.fromEntries(rows.map((r) => [r.id, [r.failed_count, r.warn_count]]))).toEqual({ [a]: [0, 1], [b]: [2, 0] });
      });
    });
  });
});

describe('checklist schedules', () => {
  it('lists scheduled checks per unit type and clears them once completed today', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      let tpl = '';
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /department-wide inventory\.check\.manage required/, () => tx`select app.set_checklist_schedule('daily', ${w.type}, 'daily', null, null)`);
      });
      await as(tx, w, w.logistics, async () => {
        tpl = (await one(tx<{ id: string }[]>`select app.save_checklist_template('daily', 'Daily truck', ${w.type}, ${tx.json([{ key: 'ok', label: 'OK', kind: 'pass_fail', required: true }] as never)}, true) as id`)).id;
        await tx`select app.save_checklist_template('weekly', 'Weekly', ${w.type}, ${tx.json([{ key: 'ok', label: 'OK', kind: 'pass_fail', required: true }] as never)}, true)`;
        await tx`select app.save_checklist_template('drug_exp', 'Drug expiration', ${w.type}, ${tx.json([{ key: 'n', label: 'N', kind: 'number', required: true }] as never)}, true)`;
        await expectDbError(tx, /day of the week/, () => tx`select app.set_checklist_schedule('weekly', ${w.type}, 'weekly', null, null)`);
        await expectDbError(tx, /Unknown checklist/, () => tx`select app.set_checklist_schedule('nope', ${w.type}, 'daily', null, null)`);
        await tx`select app.set_checklist_schedule('daily', ${w.type}, 'daily', null, null)`;
        await tx`select app.set_checklist_schedule('weekly', ${w.type}, 'weekly', 1, ${['in_service', 'reserve']})`;
        await tx`select app.set_checklist_schedule('drug_exp', ${w.type}, 'on_demand', null, null)`;
        // Setting it again replaces the active schedule.
        await tx`select app.set_checklist_schedule('daily', ${w.type}, 'daily', null, null)`;
        expect((await tx`select 1 from checklist_schedules where template_key = 'daily' and archived_at is null`).length).toBe(1);
      });
      await as(tx, w, w.crew1, async () => {
        const due = await tx<{ template_key: string; asset_id: string; due: boolean }[]>`
          select template_key, asset_id, due from checklist_due where template_key = 'daily' order by asset_id`;
        expect(due.every((d) => d.due)).toBe(true);
        expect(due).toHaveLength(2);
        await tx`select app.complete_checklist(${tpl}, ${w.medic1}, ${tx.json({ ok: 'pass' } as never)}, null)`;
        const after = await tx<{ asset_id: string; due: boolean }[]>`select asset_id, due from checklist_due where template_key = 'daily'`;
        expect(Object.fromEntries(after.map((d) => [d.asset_id, d.due]))).toEqual({ [w.medic1]: false, [w.medic2]: true });
        const onDemand = await tx<{ due: boolean }[]>`select due from checklist_due where template_key = 'drug_exp'`;
        expect(onDemand.every((d) => !d.due)).toBe(true);
      });
    });
  });
});

describe('maintenance', () => {
  it('schedules per asset type; due and overdue follow the last time it was done', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await tx`update assets set in_service_date = current_date - 100 where tenant_id = ${w.t}`;
      let pm = '';
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /department-wide inventory\.asset\.manage required/, () => tx`select app.save_maintenance_type(null, 'pm', 'PM')`);
      });
      await as(tx, w, w.logistics, async () => {
        pm = (await one(tx<{ id: string }[]>`select app.save_maintenance_type(null, 'pm', 'Preventive maintenance') as id`)).id;
        const clean = (await one(tx<{ id: string }[]>`select app.save_maintenance_type(null, 'clean', 'Cleaning') as id`)).id;
        await expectDbError(tx, /every how many days/, () => tx`select app.set_maintenance_schedule(${w.type}, ${pm}, 'interval', 0, null, null)`);
        await expectDbError(tx, /does not exist every year/, () => tx`select app.set_maintenance_schedule(${w.type}, ${clean}, 'annual', null, 2, 29)`);
        await tx`select app.set_maintenance_schedule(${w.type}, ${pm}, 'interval', 90, null, null)`;
        await tx`select app.set_maintenance_schedule(${w.type}, ${clean}, 'annual', null, 1, 1)`;
      });
      await as(tx, w, w.crew2, async () => {
        await expectDbError(tx, /cannot log events/, () => tx`select app.record_maintenance(${w.medic1}, ${pm}, current_date, null)`);
      });
      await as(tx, w, w.crew1, async () => {
        await expectDbError(tx, /not in the future/, () => tx`select app.record_maintenance(${w.medic1}, ${pm}, current_date + 5, null)`);
        await tx`select app.record_maintenance(${w.medic1}, ${pm}, current_date - 1, 'Oil and filters')`;
        const rows = await tx<{ asset_id: string; state: string; due_on: string }[]>`
          select asset_id, state, to_char(due_on, 'YYYY-MM-DD') as due_on from maintenance_due where maintenance_type_id = ${pm}`;
        const byAsset = Object.fromEntries(rows.map((r) => [r.asset_id, r.state]));
        expect(byAsset).toEqual({ [w.medic1]: 'ok', [w.medic2]: 'overdue' });
        const annual = await tx<{ due_on: string }[]>`select to_char(due_on, 'MM-DD') as due_on from maintenance_due where maintenance_type_id <> ${pm}`;
        expect(annual.every((a) => a.due_on === '01-01')).toBe(true);
      });
    });
  });
});

describe('reorder list', () => {
  it('lists supply-room items at or below their minimum with the quantity to order up to the maximum', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.logistics, async () => {
        const { id: room } = await one(tx<{ id: string }[]>`select app.create_stock_location('Supply room', 'storeroom', null, null) as id`);
        await tx`select app.set_par(${room}, ${w.gauze}, 50, 10)`;
        await tx`select app.set_par(${room}, ${w.n95}, 20, 5)`;
        await tx`select app.receive_stock(${room}, ${w.gauze}, 8)`;
        await tx`select app.receive_stock(${room}, ${w.n95}, 6)`;
        const rows = await tx<{ item_id: string; order_qty: string }[]>`select item_id, order_qty from reorder_needed where location_id = ${room}`;
        expect(rows.map((r) => [r.item_id, Number(r.order_qty)])).toEqual([[w.gauze, 42]]);
      });
    });
  });
});

describe('tenant isolation', () => {
  it('every new table shows only the caller’s department', async () => {
    await withAdmin(async (tx) => {
      const ws: W[] = [];
      for (let i = 0; i < 2; i++) {
        const w = await world(tx);
        ws.push(w);
        await as(tx, w, w.logistics, async () => {
          const cab = await cabinet(tx, w);
          const kt = (await one(tx<{ id: string }[]>`select app.save_kit_type(null, 'bag', 'Bag', false, false, true, ${tx.json([{ item: w.gauze, par: 1 }] as never)}) as id`)).id;
          await tx`select app.create_kit(${kt}, null, ${w.medic1}, null, null)`;
          await tx`select app.save_checklist_template('daily', 'Daily', ${w.type}, ${tx.json([{ key: 'ok', label: 'OK', kind: 'pass_fail', required: true }] as never)}, true)`;
          await tx`select app.set_checklist_schedule('daily', ${w.type}, 'daily', null, null)`;
          const mt = (await one(tx<{ id: string }[]>`select app.save_maintenance_type(null, 'pm', 'PM') as id`)).id;
          await tx`select app.set_maintenance_schedule(${w.type}, ${mt}, 'interval', 30, null, null)`;
          void cab;
        });
        await as(tx, w, w.crew1, async () => {
          const cab = (await one(tx<{ id: string }[]>`select id from cabinet_types`)).id;
          await tx`select app.record_cabinet_check(${w.medic1}, ${cab}, ${tx.json([{ item: w.gauze, on_hand: 0 }, { item: w.n95, on_hand: 0 }] as never)}, null)`;
        });
      }
      const [a] = ws;
      await as(tx, a!, a!.logistics, async () => {
        for (const table of ['cabinet_types', 'cabinet_type_items', 'unit_type_cabinets', 'kit_types', 'kit_type_items', 'kits', 'kit_events',
          'stock_counts', 'stock_count_lines', 'supply_requests', 'supply_request_lines', 'checklist_schedules', 'maintenance_types',
          'maintenance_schedules', 'checklist_due', 'maintenance_due']) {
          const rows = await tx<{ tenant_id: string }[]>`select distinct tenant_id from ${tx(table)}`;
          expect(rows.map((r) => r.tenant_id), table).toEqual([a!.t]);
        }
      });
    });
  });
});
