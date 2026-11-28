import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createMember, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, perms: string[] = [], scope?: Parameters<typeof grantRole>[4]) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (perms.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, perms), scope);
  return { u, m };
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const librarian = await person(tx, t, ['documents.manage', 'documents.view']);
  const reader = await person(tx, t, ['documents.view']);
  const custodian = await person(tx, t, ['custody.manage']);
  const nobody = await person(tx, t);
  return { t, librarian, reader, custodian, nobody };
}
type W = Awaited<ReturnType<typeof world>>;
const as = <T>(tx: Tx, w: { t: string }, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);

const DOCS = {
  numbering: { prefix: 'SOG', separator: '.', series: [{ code: '1', label: 'Administration' }, { code: '3', label: 'Fire operations' }] },
  ack: { audience: { all: true }, dueDays: 21, requireTypedName: false, statement: 'I have read and understand this document.', remindBeforeDays: 3, overdueEveryDays: 2 },
};
const CUSTODY = {
  counts: { frequency: 'shift_change', locationKinds: ['drug_box', 'vault'] },
  witness: { administer: false, transferToMember: true },
  seals: { drugBoxesSealed: true, checkSealOnCount: true },
};

const save = (tx: Tx, module: string, data: unknown) => tx`select app.save_module_policy(${module}, ${tx.json(data as never)})`;

describe('module_policies', () => {
  it('is isolated by tenant', async () => {
    await withAdmin(async (tx) => {
      const a = await world(tx);
      const b = await world(tx);
      await as(tx, a, a.librarian, () => save(tx, 'documents', DOCS));
      await as(tx, b, b.librarian, () => save(tx, 'documents', DOCS));
      const seen = await as(tx, a, a.librarian, async () => (await tx<{ tenant_id: string }[]>`select distinct tenant_id from module_policies`).map((r) => r.tenant_id));
      expect(seen).toEqual([a.t]);
    });
  });

  it('has no direct writes; saving needs the module manage permission department-wide', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, async () => {
        await expectDbError(tx, /permission denied|row-level security/, () => tx`insert into module_policies (tenant_id, module, data) values (${w.t}, 'documents', '{}')`);
        await expectDbError(tx, /custody\.manage required/, () => save(tx, 'custody', CUSTODY));
        await save(tx, 'documents', DOCS);
        await expectDbError(tx, /permission denied/, () => tx`update module_policies set data = '{}'`);
        await expectDbError(tx, /permission denied/, () => tx`delete from module_policies`);
      });
      await as(tx, w, w.reader, () => expectDbError(tx, /documents\.manage required/, () => save(tx, 'documents', DOCS)));
      await as(tx, w, w.custodian, () => save(tx, 'custody', CUSTODY));

      // A station-scoped manager is not enough for a department policy.
      const s = (await tx<{ id: string }[]>`
        insert into org_units (tenant_id, type_id, name)
        select ${w.t}, id, 'Station 9' from org_unit_types where tenant_id = ${w.t} limit 1 returning id`)[0]?.id;
      if (s) {
        const local = await person(tx, w.t, ['documents.manage'], { scopeKind: 'org_unit', orgUnitId: s });
        await as(tx, w, local, () => expectDbError(tx, /documents\.manage required/, () => save(tx, 'documents', DOCS)));
      }
    });
  });

  it('keeps one row per module, bumps the version on every save and audits it', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, async () => {
        await save(tx, 'documents', DOCS);
        await save(tx, 'documents', { ...DOCS, ack: { ...DOCS.ack, dueDays: 30 } });
        const rows = await tx<{ version: number; data: typeof DOCS }[]>`select version, data from module_policies where module = 'documents'`;
        expect(rows).toHaveLength(1);
        expect(rows[0]!.version).toBe(2);
        expect(rows[0]!.data.ack.dueDays).toBe(30);
      });
      const audit = await tx<{ action: string }[]>`select action from audit_log where table_name = 'module_policies' and tenant_id = ${w.t} order by id`;
      expect(audit.map((a) => a.action)).toEqual(['insert', 'update']);
    });
  });

  it('validates the policy', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, async () => {
        await expectDbError(tx, /unknown policy/, () => save(tx, 'payroll', {}));
        await expectDbError(tx, /must be an object/, () => save(tx, 'documents', [1]));
        await expectDbError(tx, /Due days/, () => save(tx, 'documents', { ...DOCS, ack: { ...DOCS.ack, dueDays: 0 } }));
        await expectDbError(tx, /Reminder/, () => save(tx, 'documents', { ...DOCS, ack: { ...DOCS.ack, overdueEveryDays: 0 } }));
        await expectDbError(tx, /audience/, () => save(tx, 'documents', { ...DOCS, ack: { ...DOCS.ack, audience: 'everyone' } }));
        await expectDbError(tx, /too large/, () => save(tx, 'documents', { ...DOCS, filler: 'x'.repeat(70000) }));
      });
      await as(tx, w, w.custodian, async () => {
        await expectDbError(tx, /count frequency/, () => save(tx, 'custody', { ...CUSTODY, counts: { ...CUSTODY.counts, frequency: 'hourly' } }));
      });
    });
  });

  it('documents policy is readable by library users; custody policy only by custody holders', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, () => save(tx, 'documents', DOCS));
      await as(tx, w, w.custodian, () => save(tx, 'custody', CUSTODY));
      const seen = (who: { u: string }) => as(tx, w, who, async () =>
        (await tx<{ module: string }[]>`select module from module_policies order by module`).map((r) => r.module));
      expect(await seen(w.reader)).toEqual(['documents']);
      expect(await seen(w.custodian)).toEqual(['custody']);
      expect(await seen(w.nobody)).toEqual([]);
    });
  });
});

describe('reading audience by rank and shift', () => {
  async function docWorld(tx: Tx) {
    const w = await world(tx);
    const chief = await person(tx, w.t, ['sog.assign', 'documents.view']);
    const [rank] = await tx<{ id: string }[]>`insert into ranks (tenant_id, key, label, sort) values (${w.t}, 'captain', 'Captain', 1) returning id`;
    const [shift] = await tx<{ id: string }[]>`insert into shifts (tenant_id, key, label) values (${w.t}, 'a', 'A Shift') returning id`;
    const [type] = await tx<{ id: string }[]>`insert into org_unit_types (tenant_id, key, label) values (${w.t}, 'station', 'Station') returning id`;
    const [unit] = await tx<{ id: string }[]>`insert into org_units (tenant_id, type_id, name) values (${w.t}, ${type!.id}, 'Station 1') returning id`;
    await tx`update members set rank_id = ${rank!.id} where id = ${w.reader.m}`;
    await tx`insert into member_assignments (tenant_id, member_id, org_unit_id, shift_id, effective) values (${w.t}, ${w.nobody.m}, ${unit!.id}, ${shift!.id}, '[2020-01-01,)')`;
    const [f] = await tx<{ id: string }[]>`insert into document_folders (tenant_id, name) values (${w.t}, 'SOGs') returning id`;
    const [d] = await tx<{ id: string }[]>`insert into documents (tenant_id, folder_id, kind, title, requires_ack) values (${w.t}, ${f!.id}, 'sog', 'Hose', true) returning id`;
    const vid = crypto.randomUUID();
    const [att] = await tx<{ id: string }[]>`
      insert into attachments (tenant_id, entity, entity_id, object_path, file_name, mime_type, size_bytes, sha256)
      values (${w.t}, 'document_version', ${vid}, ${`${w.t}/document_version/${vid}/x.pdf`}, 'x.pdf', 'application/pdf', 1, 'a') returning id`;
    await tx`insert into document_versions (id, tenant_id, document_id, version_no, label, attachment_id) values (${vid}, ${w.t}, ${d!.id}, 1, '1.0', ${att!.id})`;
    await tx`update document_versions set status = 'published', effective_from = current_date, published_at = now() where id = ${vid}`;
    return { ...w, chief, rank: rank!.id, shift: shift!.id, doc: d!.id, version: vid };
  }

  it('assigns to members holding a rank or working a shift', async () => {
    await withAdmin(async (tx) => {
      const w = await docWorld(tx);
      const id = await as(tx, w, w.chief, async () =>
        (await tx<{ id: string }[]>`select app.assign_reading(${w.version}, ${tx.json({ rank_ids: [w.rank], shift_ids: [w.shift] })}, null, null, false) as id`)[0]!.id);
      const who = (await tx<{ member_id: string }[]>`select member_id from reading_assignees where reading_id = ${id}`).map((r) => r.member_id).sort();
      expect(who).toEqual([w.reader.m, w.nobody.m].sort());
    });
  });

  it('refuses an audience with only unknown ranks', async () => {
    await withAdmin(async (tx) => {
      const w = await docWorld(tx);
      await as(tx, w, w.chief, () =>
        expectDbError(tx, /No active members match/, () => tx`select app.assign_reading(${w.version}, ${tx.json({ rank_ids: [crypto.randomUUID()] })}, null, null, false)`));
    });
  });
});

describe('reminder schedule follows the documents policy', () => {
  async function reading(tx: Tx, w: W, dueOffset: number) {
    const [f] = await tx<{ id: string }[]>`insert into document_folders (tenant_id, name) values (${w.t}, ${'F' + crypto.randomUUID().slice(0, 5)}) returning id`;
    const [d] = await tx<{ id: string }[]>`insert into documents (tenant_id, folder_id, kind, title, requires_ack) values (${w.t}, ${f!.id}, 'sog', 'Ladders', true) returning id`;
    const vid = crypto.randomUUID();
    const [att] = await tx<{ id: string }[]>`
      insert into attachments (tenant_id, entity, entity_id, object_path, file_name, mime_type, size_bytes, sha256)
      values (${w.t}, 'document_version', ${vid}, ${`${w.t}/document_version/${vid}/x.pdf`}, 'x.pdf', 'application/pdf', 1, 'a') returning id`;
    await tx`insert into document_versions (id, tenant_id, document_id, version_no, label, attachment_id) values (${vid}, ${w.t}, ${d!.id}, 1, '1.0', ${att!.id})`;
    await tx`update document_versions set status = 'published', effective_from = current_date, published_at = now() where id = ${vid}`;
    const [today] = await tx<{ d: string }[]>`select (now() at time zone timezone)::date::text as d from tenants where id = ${w.t}`;
    const [r] = await tx<{ id: string }[]>`
      insert into required_readings (tenant_id, document_id, version_id, audience, due_on, statement)
      values (${w.t}, ${d!.id}, ${vid}, '{"all": true}', ${today!.d}::date + ${dueOffset}::int, 'I have read and understand this.') returning id`;
    await tx`insert into reading_assignees (tenant_id, reading_id, member_id) select ${w.t}, ${r!.id}, id from members where tenant_id = ${w.t}`;
    await tx`insert into reading_reminders (tenant_id, reading_id, member_id, sent_on, kind)
             select ${w.t}, ${r!.id}, id, ${today!.d}::date - 1, 'assigned' from members where tenant_id = ${w.t}`;
    return { id: r!.id, today: today!.d };
  }
  const send = async (tx: Tx) => (await tx<{ n: number }[]>`select app.send_reading_reminders() as n`)[0]!.n;
  const members = 4;

  it('sends the before-due reminder the configured number of days ahead', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, () => save(tx, 'documents', DOCS)); // remindBeforeDays 3
      await reading(tx, w, 7);
      expect(await send(tx)).toBe(0);
      const w2 = await world(tx);
      await as(tx, w2, w2.librarian, () => save(tx, 'documents', DOCS));
      const r = await reading(tx, w2, 3);
      expect(await send(tx)).toBe(members);
      const kinds = await tx<{ kind: string }[]>`select distinct kind from reading_reminders where reading_id = ${r.id} and kind <> 'assigned'`;
      expect(kinds.map((k) => k.kind)).toEqual(['before']);
    });
  });

  it('repeats overdue reminders at the configured interval', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, () => save(tx, 'documents', DOCS)); // overdueEveryDays 2
      const r = await reading(tx, w, -5);
      await tx`insert into reading_reminders (tenant_id, reading_id, member_id, sent_on, kind)
               select ${w.t}, ${r.id}, id, ${r.today}::date - 2, 'overdue' from members where tenant_id = ${w.t}`;
      expect(await send(tx)).toBe(members); // two days since the last one: due again
      expect(await send(tx)).toBe(0);
    });
  });

  it('a before-due reminder of 0 days turns that reminder off', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.librarian, () => save(tx, 'documents', { ...DOCS, ack: { ...DOCS.ack, remindBeforeDays: 0 } }));
      await reading(tx, w, 7);
      expect(await send(tx)).toBe(0);
    });
  });
});
