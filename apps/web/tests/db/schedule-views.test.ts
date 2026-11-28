import { afterAll, describe, expect, it } from 'vitest';
import { can as evaluate, toGrants, type MyGrantRow } from '@soma/auth';
import { localDateOf } from '@soma/schedule-engine';
import { asUser, closeTestDb, withAdmin, type Tx } from '@soma/db/src/test-harness';
import { loadDailySummary, loadScheduleDays } from '@/server/scheduling/daily';
import { generateRoster } from '@/server/scheduling/generate';
import type { Can } from '@/server/scheduling/roster';
import { staffingWindow } from '@/server/scheduling/staffing';

afterAll(() => closeTestDb());

const TZ = 'America/New_York';
type Demo = { tenantId: string; userId: string };

async function demo(tx: Tx): Promise<Demo> {
  const [row] = await tx<Demo[]>`
    select t.id as "tenantId", u.id as "userId"
    from tenants t, auth.users u where t.slug = 'demo-fire-rescue' and u.email = 'admin@soma.local'`;
  if (!row) throw new Error('Demo Fire Rescue is not seeded; run supabase db reset && pnpm db:seed');
  return row;
}

async function asDeptAdmin<T>(tx: Tx, d: Demo, fn: (can: Can) => Promise<T>): Promise<T> {
  return asUser(tx, { sub: d.userId, tenant_id: d.tenantId }, async () => {
    const grants = toGrants(await tx<MyGrantRow[]>`select * from app.my_grants()`);
    const [me] = await tx<{ id: string }[]>`select app.my_member_id() as id`;
    return fn((permission, target) => evaluate(grants, me!.id, permission, target, new Date()).allowed);
  });
}

/** A second approved pattern ('command', 07:30, same rotation) and a schedule group for Engine 1's unit. */
async function commandSchedule(tx: Tx, d: Demo): Promise<{ unitId: string }> {
  const [base] = await tx<{ payload: Record<string, unknown>; effective: string }[]>`
    select payload, effective::text from config_versions
    where tenant_id = ${d.tenantId} and kind = 'schedule.pattern' and key = 'default' and status = 'approved'`;
  await tx`insert into config_versions (tenant_id, kind, key, version, status, effective, payload)
           values (${d.tenantId}, 'schedule.pattern', 'command', 1, 'approved', ${base!.effective}::tstzrange,
                   ${tx.json({ ...base!.payload, shiftStart: '07:30' } as never)})`;
  const [unit] = await tx<{ id: string }[]>`select id from org_units where tenant_id = ${d.tenantId} and name = 'Engine 1'`;
  await asUser(tx, { sub: d.userId, tenant_id: d.tenantId }, async () => {
    const [group] = await tx<{ id: string }[]>`select app.save_schedule_group(null, 'command', 'Command', 'command', 1) as id`;
    const id = group!.id;
    await tx`select app.set_unit_schedule_group(${unit!.id}, ${id})`;
  });
  return { unitId: unit!.id };
}

describe('a pattern per schedule group', () => {
  it('generates each unit from its schedule group’s pattern and start time', async () => {
    await withAdmin(async (tx) => {
      const d = await demo(tx);
      const { unitId } = await commandSchedule(tx, d);
      await asDeptAdmin(tx, d, (can) => generateRoster(tx, can, '2026-12-01', '2026-12-08'));
      const starts = await tx<{ unit: string; t: string }[]>`
        select distinct (ou.id = ${unitId}) :: text as unit, to_char(lower(a.during) at time zone ${TZ}, 'HH24:MI') as t
        from shift_assignments a join seats s on s.id = a.seat_id join org_units ou on ou.id = s.org_unit_id
        where a.tenant_id = ${d.tenantId} and a.source = 'generated' and a.status = 'scheduled'
          and lower(a.during) >= '2026-12-01' and lower(a.during) < '2026-12-08'`;
      expect(starts.filter((r) => r.unit === 'true').map((r) => r.t)).toEqual(['07:30']);
      expect(starts.filter((r) => r.unit === 'false').map((r) => r.t)).toEqual(['07:00']);
    });
  });
});

describe('daily summary', () => {
  it('shows split pieces, an Open row for the uncovered piece and the unit’s own start time', async () => {
    await withAdmin(async (tx) => {
      const d = await demo(tx);
      const { unitId } = await commandSchedule(tx, d);
      await asDeptAdmin(tx, d, (can) => generateRoster(tx, can, '2026-12-01', '2026-12-08'));
      // Replace one Engine 1 shift on Dec 3 with its first half only.
      const [a] = await tx<{ id: string; seat_id: string; member_id: string; lo: Date }[]>`
        select a.id, a.seat_id, a.member_id, lower(a.during) as lo
        from shift_assignments a join seats s on s.id = a.seat_id
        where s.org_unit_id = ${unitId} and a.status = 'scheduled' and (lower(a.during) at time zone ${TZ})::date = '2026-12-03'
        order by s.sort limit 1`;
      expect(a).toBeDefined();
      await tx`update shift_assignments set status = 'cancelled', cancelled_reason = 'Split for the test' where id = ${a!.id}`;
      await tx`insert into shift_assignments (tenant_id, member_id, seat_id, during, type, source)
               values (${d.tenantId}, ${a!.member_id}, ${a!.seat_id}, tstzrange(${a!.lo.toISOString()}::timestamptz, ${a!.lo.toISOString()}::timestamptz + interval '12 hours'), 'regular', 'manual')`;

      const day = await asDeptAdmin(tx, d, () => loadDailySummary(tx, '2026-12-03', { groupId: null, unitId }));
      expect(day.units).toHaveLength(1);
      const unit = day.units[0]!;
      expect(unit.shiftStart).toBe('07:30');
      const pieces = unit.rows.filter((r) => r.seatId === a!.seat_id);
      expect(pieces.map((r) => [r.kind, localDateOf(r.start, TZ), r.start.toISOString()])).toEqual([
        ['assigned', '2026-12-03', a!.lo.toISOString()],
        ['open', '2026-12-03', new Date(a!.lo.getTime() + 12 * 3.6e6).toISOString()],
      ]);
      expect(unit.open).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(day.extra) && Array.isArray(day.trades) && Array.isArray(day.timeOff) && Array.isArray(day.events)).toBe(true);

      const week = await asDeptAdmin(tx, d, () => loadScheduleDays(tx, '2026-12-01', 7, { groupId: null, unitId: null }));
      expect(week.days).toHaveLength(7);
      expect(week.days.every((x) => x.units.length > 1)).toBe(true);
    });
  });
});

describe('operational day', () => {
  it('starts at the configured day start, else the main pattern’s start', async () => {
    await withAdmin(async (tx) => {
      const d = await demo(tx);
      await asUser(tx, { sub: d.userId, tenant_id: d.tenantId }, async () => {
        const before = await staffingWindow(tx, '2026-12-03');
        expect(before.start.toISOString()).toBe(new Date('2026-12-03T07:00:00-05:00').toISOString());
        await tx`select app.save_schedule_settings('06:00', '{}'::jsonb)`;
        const after = await staffingWindow(tx, '2026-12-03');
        expect(after.start.toISOString()).toBe(new Date('2026-12-03T06:00:00-05:00').toISOString());
      });
    });
  });
});
