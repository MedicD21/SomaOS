import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createMember, createOrgUnit, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

const SHA = 'a'.repeat(64);
const PERM = 'admin.members.manage';

async function person(tx: Tx, t: string, perms: string[] = [], scope?: string) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (perms.length) {
    const role = await createRole(tx, t, `r_${m.slice(0, 6)}`, perms);
    await grantRole(tx, t, m, role, scope ? { scopeKind: 'org_unit', orgUnitId: scope } : {});
  }
  return { u, m };
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const admin = await person(tx, t, [PERM]);
  const admin2 = await person(tx, t, [PERM]);
  const station = await person(tx, t, [PERM], await createOrgUnit(tx, t));
  const nobody = await person(tx, t);
  return { t, admin, admin2, station, nobody };
}
type W = Awaited<ReturnType<typeof world>>;
const as = <T>(tx: Tx, w: W, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);

const draft = async (tx: Tx, rows: string[][] = [['Ana', 'Diaz'], ['Bo', 'Li']], permission = PERM) =>
  (await tx<{ id: string }[]>`
    select app.create_import_draft('members', ${permission}, 'roster.csv', ${SHA}, ${['First', 'Last']}::text[], ${tx.json(rows)}) as id`)[0]!.id;
const plan = (n: number, planned = 'create') =>
  Array.from({ length: n }, (_, i) => ({ row: i + 1, planned, data: planned === 'error' ? null : { first_name: `F${i}`, last_name: 'L' }, message: null }));
const queue = async (tx: Tx, id: string, p: unknown = plan(2)) =>
  (await tx<{ s: string }[]>`select app.queue_import_batch(${id}::uuid, ${tx.json({ First: 'firstName', Last: 'lastName' })}, null, ${tx.json(p as never)}) as s`)[0]!.s;

describe('csv import tables', () => {
  it('are isolated by tenant', async () => {
    await withAdmin(async (tx) => {
      const a = await world(tx);
      const b = await world(tx);
      await as(tx, a, a.admin, () => draft(tx));
      await as(tx, b, b.admin, () => draft(tx));
      await as(tx, a, a.admin, async () => {
        for (const table of ['import_batches', 'import_rows']) {
          const r = await tx<{ tenant_id: string }[]>`select distinct tenant_id from ${tx(table)}`;
          expect(r.map((x) => x.tenant_id)).toEqual([a.t]);
        }
      });
    });
  });

  it('have no direct writes for signed-in users', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const id = await as(tx, w, w.admin, () => draft(tx));
      await as(tx, w, w.admin, async () => {
        await expectDbError(tx, /permission denied/, () => tx`update import_batches set status = 'committed' where id = ${id}`);
        await expectDbError(tx, /permission denied/, () => tx`update import_rows set status = 'created' where batch_id = ${id}`);
        await expectDbError(tx, /permission denied/, () => tx`delete from import_rows where batch_id = ${id}`);
        await expectDbError(tx, /permission denied/, () => tx`insert into import_templates (tenant_id, target, permission, name, mapping) values (${w.t}, 'members', ${PERM}, 'x', '{}')`);
      });
    });
  });

  it('need the permission department-wide to upload, and to read', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.nobody, () => expectDbError(tx, /department-wide admin.members.manage required/, () => draft(tx)));
      await as(tx, w, w.station, () => expectDbError(tx, /department-wide admin.members.manage required/, () => draft(tx)));
      const id = await as(tx, w, w.admin, () => draft(tx));
      await as(tx, w, w.nobody, async () => expect(await tx`select 1 from import_batches where id = ${id}`).toHaveLength(0));
      await as(tx, w, w.admin2, async () => expect(await tx`select 1 from import_rows where batch_id = ${id}`).toHaveLength(2));
    });
  });

  it('stores the file rows as uploaded and refuses malformed or oversized uploads', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, async () => {
        const id = await draft(tx, [['Ana', 'Diaz'], ['=cmd()', '']]);
        const rows = await tx<{ row_number: number; cells: string[]; status: string }[]>`select row_number, cells, status from import_rows where batch_id = ${id} order by row_number`;
        expect(rows).toEqual([{ row_number: 1, cells: ['Ana', 'Diaz'], status: 'pending' }, { row_number: 2, cells: ['=cmd()', ''], status: 'pending' }]);
        await expectDbError(tx, /one text cell per column/, () => draft(tx, [['only one']]));
        await expectDbError(tx, /no rows/, () => draft(tx, []));
        await expectDbError(tx, /at most 5000 rows/, () => draft(tx, Array.from({ length: 5001 }, () => ['a', 'b'])));
      });
    });
  });

  it('queues once with a plan for every row, and only the author can start it', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const id = await as(tx, w, w.admin, () => draft(tx));
      await as(tx, w, w.admin2, () => expectDbError(tx, /only the person who uploaded/, () => queue(tx, id)));
      await as(tx, w, w.admin, async () => {
        await expectDbError(tx, /does not match the file/, () => queue(tx, id, plan(1)));
        await expectDbError(tx, /does not match the file/, () => queue(tx, id, [...plan(1), { row: 1, planned: 'create', data: {} }]));
        await expectDbError(tx, /does not match the file/, () => queue(tx, id, [{ row: 1, planned: 'create', data: {} }, { row: 2, planned: 'delete', data: {} }]));
        expect(await queue(tx, id, [plan(2)[0], { row: 2, planned: 'error', data: null, message: 'firstName: Required' }])).toBe('queued');
        expect(await queue(tx, id)).toBe('queued'); // a double click changes nothing
      });
      const rows = await tx<{ row_number: number; status: string; planned: string; data: unknown }[]>`
        select row_number, status, planned, data from import_rows where batch_id = ${id} order by row_number`;
      expect(rows).toEqual([
        { row_number: 1, status: 'pending', planned: 'create', data: { first_name: 'F0', last_name: 'L' } },
        { row_number: 2, status: 'invalid', planned: 'error', data: null },
      ]);
      const [b] = await tx`select status, counts from import_batches where id = ${id}`;
      expect(b).toMatchObject({ status: 'queued', counts: { create: 1, error: 1 } });
      expect(await tx`select 1 from jobs where kind = 'csv-import' and payload->>'batch_id' = ${id}`).toHaveLength(1);
    });
  });

  it('discards drafts, and undo is only for finished imports and queued once', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const id = await as(tx, w, w.admin, () => draft(tx));
      await as(tx, w, w.admin, () => expectDbError(tx, /only a finished import/, () => tx`select app.request_import_undo(${id}::uuid)`));
      await tx`update import_batches set status = 'committed' where id = ${id}`;
      await as(tx, w, w.nobody, () => expectDbError(tx, /unknown import|required/, () => tx`select app.request_import_undo(${id}::uuid)`));
      await as(tx, w, w.admin2, async () => {
        expect((await tx`select app.request_import_undo(${id}::uuid) as s`)[0]!.s).toBe('undoing');
        expect((await tx`select app.request_import_undo(${id}::uuid) as s`)[0]!.s).toBe('undoing');
      });
      expect(await tx`select 1 from jobs where kind = 'csv-import-undo' and payload->>'batch_id' = ${id}`).toHaveLength(1);
      const other = await as(tx, w, w.admin, () => draft(tx));
      await as(tx, w, w.admin, () => tx`select app.discard_import_draft(${other}::uuid)`);
      expect((await tx`select status from import_batches where id = ${other}`)[0]!.status).toBe('discarded');
      await as(tx, w, w.admin, () => expectDbError(tx, /can no longer be started/, () => queue(tx, other)));
    });
  });

  it('saves templates by name (same name replaces), archives them, and audits batches', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, async () => {
        const save = async (name: string, mapping: unknown) =>
          (await tx`select app.save_import_template('members', ${PERM}, ${name}, ${tx.json(mapping as never)}) as id`)[0]!.id as string;
        const a = await save('NinthBrain roster', { First: 'firstName' });
        expect(await save(' ninthbrain ROSTER ', { Given: 'firstName' })).toBe(a);
        await expectDbError(tx, /mapping must pair/, () => save('Bad', { First: 1 }));
        await expectDbError(tx, /name the template/, () => save('  ', {}));
        await tx`select app.archive_import_template(${a}::uuid)`;
        expect(await tx`select 1 from import_templates where archived_at is null`).toHaveLength(0);
        await draft(tx);
      });
      await as(tx, w, w.nobody, () => expectDbError(tx, /required to import/, () =>
        tx`select app.save_import_template('members', ${PERM}, 'x', '{}')`));
      expect(await tx`select 1 from audit_log where tenant_id = ${w.t} and table_name = 'import_batches' and action = 'insert'`).toHaveLength(1);
      expect(await tx`select 1 from audit_log where tenant_id = ${w.t} and table_name = 'import_templates'`).not.toHaveLength(0);
    });
  });
});
