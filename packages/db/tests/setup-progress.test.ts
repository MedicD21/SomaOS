import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import { createMember, createRole, createTenant, grantRole, userInTenant } from './helpers';

afterAll(closeTestDb);

async function person(tx: Tx, t: string, perms: string[] = []) {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u });
  if (perms.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 6)}`, perms));
  return { u, m };
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const admin = await person(tx, t, ['admin.tenant.manage', 'admin.members.manage']);
  const admin2 = await person(tx, t, ['admin.tenant.manage', 'admin.members.manage']);
  const nobody = await person(tx, t);
  return { t, admin, admin2, nobody };
}
type W = Awaited<ReturnType<typeof world>>;

const as = <T>(tx: Tx, w: W, who: { u: string }, fn: () => Promise<T>) => asUser(tx, { sub: who.u, tenant_id: w.t }, fn);

type SaveOpts = { wizard?: string; permission?: string; subject?: string | null; personal?: boolean; step?: string; done?: string[]; data?: unknown };
const save = async (tx: Tx, o: SaveOpts = {}) =>
  (
    await tx<{ id: string }[]>`
      select app.save_setup_progress(${o.wizard ?? 'department-setup'}, ${o.permission ?? 'admin.tenant.manage'},
        ${o.subject ?? null}::uuid, ${o.personal ?? false}, ${o.step ?? 'basics'}, ${o.done ?? []}::text[],
        ${tx.json((o.data ?? { basics: { name: 'Test FD' } }) as never)}) as id`
  )[0]!.id;
const complete = (tx: Tx, o: SaveOpts = {}) =>
  tx`select app.complete_setup_progress(${o.wizard ?? 'department-setup'}, ${o.permission ?? 'admin.tenant.manage'},
       ${o.subject ?? null}::uuid, ${o.personal ?? false})`;
const discard = (tx: Tx, o: SaveOpts = {}) =>
  tx`select app.discard_setup_progress(${o.wizard ?? 'department-setup'}, ${o.permission ?? 'admin.tenant.manage'},
       ${o.subject ?? null}::uuid, ${o.personal ?? false})`;
const rows = (tx: Tx) =>
  tx<{ id: string; wizard_key: string; step_key: string; completed_steps: string[]; data: Record<string, unknown>; completed_at: Date | null; user_id: string | null }[]>`
    select id, wizard_key, step_key, completed_steps, data, completed_at, user_id from setup_progress
    where discarded_at is null order by created_at, id`;

describe('setup_progress', () => {
  it('is isolated by tenant', async () => {
    await withAdmin(async (tx) => {
      const a = await world(tx);
      const b = await world(tx);
      await as(tx, a, a.admin, () => save(tx));
      await as(tx, b, b.admin, () => save(tx, { data: { basics: { name: 'B' } } }));
      await as(tx, a, a.admin, async () => {
        const r = await tx<{ tenant_id: string }[]>`select distinct tenant_id from setup_progress`;
        expect(r.map((x) => x.tenant_id)).toEqual([a.t]);
      });
    });
  });

  it('has no direct writes for signed-in users', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const id = await as(tx, w, w.admin, () => save(tx));
      await as(tx, w, w.admin, () =>
        expectDbError(tx, /permission denied/, () => tx`update setup_progress set step_key = 'x' where id = ${id}`));
      await as(tx, w, w.admin, () => expectDbError(tx, /permission denied/, () => tx`delete from setup_progress where id = ${id}`));
      await as(tx, w, w.admin, () =>
        expectDbError(tx, /permission denied/, () =>
          tx`insert into setup_progress (tenant_id, wizard_key, permission, step_key) values (${w.t}, 'x', 'admin.tenant.manage', 'a')`));
    });
  });

  it('saves and resumes one open row per wizard', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, async () => {
        const first = await save(tx, { step: 'basics', done: [] });
        const again = await save(tx, { step: 'org', done: ['basics'], data: { basics: { name: 'Renamed FD' } } });
        expect(again).toBe(first);
        const [r] = await rows(tx);
        expect(r).toMatchObject({ step_key: 'org', completed_steps: ['basics'], data: { basics: { name: 'Renamed FD' } }, completed_at: null });
      });
      // A department-level row is shared with other holders of the permission.
      await as(tx, w, w.admin2, async () => {
        expect((await rows(tx)).map((r) => r.step_key)).toEqual(['org']);
      });
    });
  });

  it('needs the wizard permission to save or read', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, () => save(tx));
      await as(tx, w, w.nobody, async () => {
        expect(await rows(tx)).toEqual([]);
        await expectDbError(tx, /not allowed: admin\.tenant\.manage required/, () => save(tx));
        await expectDbError(tx, /not allowed/, () => complete(tx));
        await expectDbError(tx, /not allowed/, () => discard(tx));
      });
    });
  });

  it('keeps personal drafts private to their author', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const o = { wizard: 'add-member', permission: 'admin.members.manage', personal: true, step: 'identity' };
      await as(tx, w, w.admin, () => save(tx, { ...o, data: { identity: { firstName: 'Ann' } } }));
      await as(tx, w, w.admin2, async () => {
        expect(await rows(tx)).toEqual([]);
        // The second admin's own draft is a separate row.
        await save(tx, { ...o, data: { identity: { firstName: 'Bo' } } });
        expect((await rows(tx)).map((r) => (r.data.identity as { firstName: string }).firstName)).toEqual(['Bo']);
      });
      await as(tx, w, w.admin, async () => {
        const r = await rows(tx);
        expect(r.map((x) => (x.data.identity as { firstName: string }).firstName)).toEqual(['Ann']);
        expect(r[0]!.user_id).toBe(w.admin.u);
      });
    });
  });

  it('completes, then starts a fresh row on the next save; discard hides an open row', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, async () => {
        const first = await save(tx);
        await complete(tx);
        const [done] = await rows(tx);
        expect(done!.id).toBe(first);
        expect(done!.completed_at).not.toBeNull();
        const second = await save(tx, { step: 'ranks' });
        expect(second).not.toBe(first);
        await discard(tx);
        expect((await rows(tx)).map((r) => r.id)).toEqual([first]);
        // Completing with nothing open records an empty, completed row (a wizard finished in one go).
        await complete(tx, { wizard: 'other-wizard' });
        expect((await rows(tx)).find((r) => r.wizard_key === 'other-wizard')?.completed_at).not.toBeNull();
      });
    });
  });

  it('validates keys, step names and data', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await as(tx, w, w.admin, async () => {
        await expectDbError(tx, /invalid wizard key/, () => save(tx, { wizard: 'Bad Key' }));
        await expectDbError(tx, /invalid step key/, () => save(tx, { step: '' }));
        await expectDbError(tx, /wizard data must be an object/, () => save(tx, { data: [1, 2] }));
        await expectDbError(tx, /wizard data is too large/, () => save(tx, { data: { blob: 'x'.repeat(300_000) } }));
      });
    });
  });

  it('is audited', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const id = await as(tx, w, w.admin, () => save(tx));
      await as(tx, w, w.admin, () => save(tx, { step: 'org' }));
      const actions = await tx<{ action: string }[]>`
        select action from audit_log where table_name = 'setup_progress' and record_id = ${id} order by id`;
      expect(actions.map((a) => a.action)).toEqual(['insert', 'update']);
    });
  });
});
