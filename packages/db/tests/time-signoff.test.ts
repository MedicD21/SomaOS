import { afterAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/test-harness';
import { asUser, closeTestDb, expectDbError, withAdmin } from '../src/test-harness';
import {
  createBank, createLeaveRequest, createLeaveType, createMember, createOrgUnit, createRole, createSeat, createTenant,
  expectTenantIsolation, grantRole, userInTenant,
} from './helpers';

afterAll(closeTestDb);

const START = '2026-01-03';
const END = '2026-01-17'; // exclusive
const ATTEST = 'I certify that the time records above are true and complete.';

type Person = { u: string; m: string };

async function person(tx: Tx, t: string, perms: string[] = [], scope?: Parameters<typeof grantRole>[4], name = 'Pat'): Promise<Person> {
  const u = await userInTenant(tx, t);
  const m = await createMember(tx, t, { userId: u, first: name, last: `Medic${crypto.randomUUID().slice(0, 4)}` });
  if (perms.length) await grantRole(tx, t, m, await createRole(tx, t, `r_${m.slice(0, 8)}`, perms), scope);
  return { u, m };
}

async function shift(tx: Tx, t: string, member: string, seat: string, start: string, hours = 24, type = 'regular'): Promise<string> {
  const [r] = await tx<{ id: string }[]>`
    insert into shift_assignments (tenant_id, member_id, seat_id, during, type, source)
    values (${t}, ${member}, ${seat}, tstzrange((${start}::timestamp at time zone 'America/Chicago'),
            (${start}::timestamp at time zone 'America/Chicago') + make_interval(hours => ${hours})), ${type}, 'manual')
    returning id`;
  return r!.id;
}

async function world(tx: Tx) {
  const t = await createTenant(tx);
  const s1 = await createOrgUnit(tx, t, 'Station 1');
  const s2 = await createOrgUnit(tx, t, 'Station 2');
  const seat1 = await createSeat(tx, t, s1, 'Medic 1 Lead');
  const seat2 = await createSeat(tx, t, s2, 'Medic 2 Lead');
  const [b] = await tx<{ id: string }[]>`insert into shifts (tenant_id, key, label) values (${t}, 'b', 'B') returning id`;
  await tx`insert into pay_codes (tenant_id, key, label, kind) values (${t}, 'reg', 'Regular', 'regular'), (${t}, 'hold', 'Holdover', 'overtime')`;
  await tx`insert into config_versions (tenant_id, kind, key, version, status, effective, payload)
           values (${t}, 'pay.rules', 'default', 1, 'approved', tstzrange('2026-01-01 00:00 America/Chicago'::timestamptz, null),
                   ${tx.json({ assignments: { regular: { code: 'reg', multiplier: 1 }, holdover: { code: 'hold', multiplier: 1.5 } } })})`;

  const assign = (m: string, unit: string) =>
    tx`insert into member_assignments (tenant_id, member_id, org_unit_id, shift_id, effective) values (${t}, ${m}, ${unit}, ${b!.id}, '[2020-01-01,)')`;

  const subject = await person(tx, t, ['timesheet.sign'], undefined, 'Sam');
  await assign(subject.m, s1);
  const elsewhere = await person(tx, t, ['timesheet.sign'], undefined, 'Eli');
  await assign(elsewhere.m, s2);
  const idle = await person(tx, t, ['timesheet.sign'], undefined, 'Ida'); // no time this period
  const captain = await person(tx, t, ['timesheet.sign', 'timesheet.approve'], { scopeKind: 'org_unit', orgUnitId: s1 }, 'Cap');
  await assign(captain.m, s1);
  const captain2 = await person(tx, t, ['timesheet.approve'], { scopeKind: 'org_unit', orgUnitId: s2 }, 'Cal');
  const chief = await person(tx, t, ['timesheet.approve'], undefined, 'Chi');
  const payroll = await person(tx, t, ['pay.manage', 'pay.view'], undefined, 'Pay');
  const plain = await person(tx, t, [], undefined, 'Pla');

  const sh1 = await shift(tx, t, subject.m, seat1, '2026-01-04 07:00');
  const sh2 = await shift(tx, t, subject.m, seat1, '2026-01-07 07:00');
  const leaveShift = await shift(tx, t, subject.m, seat1, '2026-01-10 07:00');
  await shift(tx, t, subject.m, seat1, '2026-01-17 07:00'); // next period
  await shift(tx, t, elsewhere.m, seat2, '2026-01-05 07:00');
  await shift(tx, t, captain.m, seat1, '2026-01-05 07:00');
  const bank = await createBank(tx, t, 'vacation');
  const lt = await createLeaveType(tx, t, bank, 'vacation');
  const lr = await createLeaveRequest(tx, t, subject.m, lt, '2026-01-10', '2026-01-10', 'approved');
  await tx`update shift_assignments set status = 'cancelled', leave_request_id = ${lr}, cancelled_reason = 'leave' where id = ${leaveShift}`;
  const [te] = await tx<{ id: string }[]>`
    insert into time_entries (tenant_id, member_id, work_date, hours, type, reason) values (${t}, ${subject.m}, '2026-01-07', 3, 'holdover', 'Late call at shift change') returning id`;

  return { t, s1, s2, seat1, subject, elsewhere, idle, captain, captain2, chief, payroll, plain, sh1, sh2, leaveShift, te: te!.id };
}

type World = Awaited<ReturnType<typeof world>>;

const savePolicy = (tx: Tx, o: { steps?: unknown[]; closeMode?: string; requires?: string; deadline?: number; reminders?: boolean; every?: number; text?: string } = {}) =>
  tx<{ id: string }[]>`select app.save_time_signoff_policy(${o.text ?? ATTEST}, ${tx.json((o.steps ?? [{ label: 'Supervisor', scope: 'covering' }, { label: 'Chief', scope: 'department' }]) as never)},
    ${o.deadline ?? 3}, ${o.reminders ?? true}, ${o.every ?? 2}, ${o.closeMode ?? 'warn'}, ${o.requires ?? 'signed'}) as id`;

async function withPolicy(tx: Tx, w: World, o: Parameters<typeof savePolicy>[1] = {}) {
  await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, () => savePolicy(tx, o));
}

const records = (tx: Tx, member: string) =>
  tx<{ key: string; kind: string; unit: string | null; position: string | null; code: string; code_label: string; category: string; hours: string }[]>`
    select * from app.time_sheet_records(${member}, ${START}::date, ${END}::date)`;

const allVerified = async (tx: Tx, member: string) => (await records(tx, member)).map((r) => ({ key: r.key, verified: true }));

const sign = (tx: Tx, lines: unknown[], name = 'Sam Medic', start = START, end = END) =>
  tx<{ id: string }[]>`select app.sign_time_sheet(${start}::date, ${end}::date, ${tx.json(lines as never)}, ${name}) as id`;

const decide = (tx: Tx, sub: string, action: string, comment: string | null = null, corrections: unknown = null) =>
  tx<{ id: string }[]>`select app.decide_time_sheet(${sub}, ${action}, ${comment}, ${corrections === null ? null : tx.json(corrections as never)}) as id`;

const status = async (tx: Tx, member: string) =>
  (await tx<{ status: string; approvals: number; next_step: string | null }[]>`
    select status, approvals, next_step from time_sheet_status where member_id = ${member} and period_start = ${START}`)[0];

describe('policy', () => {
  it('only department-wide pay.manage saves it; each save is a new version, never an edit', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await asUser(tx, { sub: w.chief.u, tenant_id: w.t }, () => expectDbError(tx, /pay\.manage required/, () => savePolicy(tx)));
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => {
        await savePolicy(tx);
        await savePolicy(tx, { closeMode: 'block' });
        const rows = await tx<{ version: number; close_mode: string }[]>`select version, close_mode from time_signoff_policies order by version`;
        expect(rows.map((r) => [r.version, r.close_mode])).toEqual([[1, 'warn'], [2, 'block']]);
        await expectDbError(tx, /permission denied|append-only/, () => tx`update time_signoff_policies set close_mode = 'off'`);
      });
      await expectDbError(tx, /append-only/, () => tx`delete from time_signoff_policies where tenant_id = ${w.t}`);
    });
  });

  it('validates the statement, steps, deadlines and close settings', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /20 to 2000 characters/, () => savePolicy(tx, { text: 'Too short' }));
        await expectDbError(tx, /name each step/, () => savePolicy(tx, { steps: [{ label: '', scope: 'covering' }] }));
        await expectDbError(tx, /choose who approves/, () => savePolicy(tx, { steps: [{ label: 'Boss', scope: 'anyone' }] }));
        await expectDbError(tx, /at most 5/, () => savePolicy(tx, { steps: Array.from({ length: 6 }, () => ({ label: 'Boss', scope: 'department' })) }));
        await expectDbError(tx, /0 to 60 days/, () => savePolicy(tx, { deadline: 61 }));
        await expectDbError(tx, /1 to 14 days/, () => savePolicy(tx, { every: 0 }));
        await expectDbError(tx, /Add an approval step/, () => savePolicy(tx, { steps: [], requires: 'approved' }));
        await savePolicy(tx, { steps: [] });
      });
    });
  });
});

describe('records', () => {
  it('lists shifts, leave and time entries with unit, position, pay code and category', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        const rows = await records(tx, w.subject.m);
        expect(rows.map((r) => [r.key, r.kind, r.code_label, r.category, Number(r.hours)])).toEqual([
          [`shift:${w.sh1}`, 'shift', 'Regular', 'worked', 24],
          [`shift:${w.sh2}`, 'shift', 'Regular', 'worked', 24],
          [`time:${w.te}`, 'time_entry', 'Holdover', 'worked', 3],
          [`shift:${w.leaveShift}`, 'leave', 'vacation', 'time_off', 24],
        ]);
        expect(rows[0]!.unit).toBe('Station 1');
        expect(rows[0]!.position).toBe('Medic 1 Lead');
        await expectDbError(tx, /cannot see this time sheet/, () => records(tx, w.elsewhere.m));
      });
      // A covering approver and payroll see them; an approver at another station does not.
      await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, async () => expect((await records(tx, w.subject.m)).length).toBe(4));
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => expect((await records(tx, w.subject.m)).length).toBe(4));
      await asUser(tx, { sub: w.captain2.u, tenant_id: w.t }, () => expectDbError(tx, /cannot see this time sheet/, () => records(tx, w.subject.m)));
    });
  });
});

describe('signing', () => {
  it('needs a policy, the permission, every record reviewed, a note for different hours and a name', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /not set up/, async () => sign(tx, await allVerified(tx, w.subject.m)));
      });
      await withPolicy(tx, w);
      await asUser(tx, { sub: w.plain.u, tenant_id: w.t }, () => expectDbError(tx, /timesheet\.sign required/, () => sign(tx, [])));
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        const lines = await allVerified(tx, w.subject.m);
        await expectDbError(tx, /Review every time record/, () => sign(tx, lines.slice(1)));
        await expectDbError(tx, /Unknown time record/, () => sign(tx, [...lines, { key: 'shift:nope', verified: true }]));
        await expectDbError(tx, /hours from 0 to 48/, () => sign(tx, [{ ...lines[0]!, verified: false }, ...lines.slice(1)]));
        await expectDbError(tx, /at least 5 characters/, () => sign(tx, [{ key: lines[0]!.key, verified: false, hours: 20, note: 'no' }, ...lines.slice(1)]));
        await expectDbError(tx, /full name/, () => sign(tx, lines, ' '));
        await expectDbError(tx, /from its last day/, () => sign(tx, [], 'Sam Medic', '2099-01-01', '2099-01-15'));

        const [s] = await sign(tx, [{ key: lines[0]!.key, verified: false, hours: 20, note: 'Relieved 4 hours early' }, ...lines.slice(1)]);
        const [sub] = await tx<{ records: unknown[]; proposed_changes: number; attestation: string; steps: unknown[] }[]>`
          select records, proposed_changes, attestation, steps from time_sheet_submissions where id = ${s!.id}`;
        expect(sub!.records).toHaveLength(4);
        expect(sub!.proposed_changes).toBe(1);
        expect(sub!.attestation).toBe(ATTEST);
        expect(sub!.steps).toHaveLength(2);
        expect(await status(tx, w.subject.m)).toEqual({ status: 'pending', approvals: 0, next_step: 'Supervisor' });
        await expectDbError(tx, /already signed/, () => sign(tx, lines));
        await expectDbError(tx, /append-only/, () => tx`update time_sheet_submissions set signed_name = 'x' where id = ${s!.id}`);
      });
    });
  });
});

describe('approval chain', () => {
  it('supervisor covering the member, then a different department-wide chief; nobody approves their own', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w);
      const sub = await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, w.subject.m)))[0]!.id);
      const own = await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, w.captain.m), 'Cap Medic'))[0]!.id);

      await asUser(tx, { sub: w.captain2.u, tenant_id: w.t }, () => expectDbError(tx, /cannot approve the Supervisor step/, () => decide(tx, sub, 'approve')));
      await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /your own time sheet/, () => decide(tx, own, 'approve'));
        await decide(tx, sub, 'approve', 'Looks right');
        expect(await status(tx, w.subject.m)).toEqual({ status: 'pending', approvals: 1, next_step: 'Chief' });
        // The second step is department-wide: a covering supervisor cannot take it.
        await expectDbError(tx, /cannot approve the Chief step|already approved an earlier step/, () => decide(tx, sub, 'approve'));
      });
      await asUser(tx, { sub: w.chief.u, tenant_id: w.t }, async () => {
        await decide(tx, sub, 'approve');
        expect(await status(tx, w.subject.m)).toEqual({ status: 'approved', approvals: 2, next_step: null });
        await expectDbError(tx, /already approved/, () => decide(tx, sub, 'approve'));
      });
      const notes = await tx`select title from notifications where member_id = ${w.subject.m} and kind = 'timesheet'`;
      expect(notes.map((n) => n.title)).toContain('Your time sheet was approved');
    });
  });

  it('a department-wide approver may not take two steps of the same sheet', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w);
      const sub = await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, w.subject.m)))[0]!.id);
      await asUser(tx, { sub: w.chief.u, tenant_id: w.t }, async () => {
        await decide(tx, sub, 'approve');
        await expectDbError(tx, /another person must approve/, () => decide(tx, sub, 'approve'));
      });
    });
  });

  it('return needs a comment, notifies the member, and the member signs again as a new submission', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w);
      const first = await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, w.subject.m)))[0]!.id);
      await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /Explain why/, () => decide(tx, first, 'return', 'no'));
        await decide(tx, first, 'return', 'The holdover was 2 hours, not 3');
        await expectDbError(tx, /returned to the member/, () => decide(tx, first, 'approve'));
      });
      expect((await tx`select 1 from notifications where member_id = ${w.subject.m} and title = 'Your time sheet was returned'`).length).toBe(1);
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        expect((await status(tx, w.subject.m))!.status).toBe('returned');
        const [second] = await sign(tx, await allVerified(tx, w.subject.m));
        const rows = await tx<{ seq: number }[]>`select seq from time_sheet_submissions where member_id = ${w.subject.m} order by seq`;
        expect(rows.map((r) => r.seq)).toEqual([1, 2]);
        expect(await status(tx, w.subject.m)).toEqual({ status: 'pending', approvals: 0, next_step: 'Supervisor' });
        expect(second!.id).not.toBe(first);
      });
      await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, () => expectDbError(tx, /replaced by a newer one/, () => decide(tx, first, 'approve')));
    });
  });

  it('correct approves the step and records each correction as a new row linked to the original record', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w, { steps: [{ label: 'Supervisor', scope: 'covering' }] });
      const sub = await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, w.subject.m)))[0]!.id);
      await asUser(tx, { sub: w.captain.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /at least one corrected record/, () => decide(tx, sub, 'correct', null, []));
        await expectDbError(tx, /Unknown time record/, () => decide(tx, sub, 'correct', null, [{ key: 'time:x', hours: 2, note: 'Was two hours' }]));
        await expectDbError(tx, /Explain each correction/, () => decide(tx, sub, 'correct', null, [{ key: `time:${w.te}`, hours: 2, note: '' }]));
        await decide(tx, sub, 'correct', 'Fixed the holdover', [{ key: `time:${w.te}`, hours: 2, note: 'CAD shows 2 hours' }]);
        const [c] = await tx<{ record_key: string; hours: string; original: { hours: number } }[]>`select record_key, hours, original from time_record_corrections where submission_id = ${sub}`;
        expect(c!.record_key).toBe(`time:${w.te}`);
        expect(Number(c!.hours)).toBe(2);
        expect(Number(c!.original.hours)).toBe(3);
        expect((await status(tx, w.subject.m))!.status).toBe('approved');
      });
      // The original time entry is untouched.
      const [e] = await tx<{ hours: string; status: string }[]>`select hours, status from time_entries where id = ${w.te}`;
      expect([Number(e!.hours), e!.status]).toEqual([3, 'active']);
    });
  });

  it('with no approval steps a signed sheet is approved', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w, { steps: [] });
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        await sign(tx, await allVerified(tx, w.subject.m));
        expect((await status(tx, w.subject.m))!.status).toBe('approved');
      });
    });
  });
});

describe('visibility and status board', () => {
  it('members see only their own sheets; covering approvers their members; payroll everyone', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w);
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => sign(tx, await allVerified(tx, w.subject.m)));
      await asUser(tx, { sub: w.elsewhere.u, tenant_id: w.t }, async () => sign(tx, await allVerified(tx, w.elsewhere.m), 'Eli Medic'));
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => {
        expect((await tx`select member_id from time_sheet_submissions`).map((r) => r.member_id)).toEqual([w.subject.m]);
        await expectDbError(tx, /timesheet\.approve or pay\.view required/, () => tx`select * from app.time_signoff_board(${START}::date, ${END}::date)`);
      });
      const board = (u: string) =>
        asUser(tx, { sub: u, tenant_id: w.t }, () => tx<{ member_id: string; status: string; records: number }[]>`
          select member_id, status, records from app.time_signoff_board(${START}::date, ${END}::date)`);
      const byPayroll = await board(w.payroll.u);
      expect(new Map(byPayroll.map((r) => [r.member_id, r.status]))).toEqual(new Map([
        [w.subject.m, 'pending'], [w.elsewhere.m, 'pending'], [w.captain.m, 'not_signed'],
      ]));
      expect(byPayroll.find((r) => r.member_id === w.subject.m)!.records).toBe(4);
      expect(byPayroll.some((r) => r.member_id === w.idle.m)).toBe(false); // no time, nothing to sign
      const byCaptain = await board(w.captain.u);
      expect(byCaptain.map((r) => r.member_id)).toEqual([w.subject.m]); // not themselves, not Station 2
      await asUser(tx, { sub: w.captain2.u, tenant_id: w.t }, async () => {
        expect((await tx`select member_id from time_sheet_submissions`).map((r) => r.member_id)).toEqual([w.elsewhere.m]);
      });
    });
  });

  it('isolates tenants', async () => {
    await withAdmin(async (tx) => {
      await expectTenantIsolation(
        tx,
        'time_sheets',
        async (tenant) => {
          const m = await createMember(tx, tenant);
          await tx`insert into time_sheets (tenant_id, member_id, period_start, period_end) values (${tenant}, ${m}, ${START}, ${END})`;
        },
        (tenant) => tx`insert into time_sheets (tenant_id, member_id, period_start, period_end) values (${tenant}, gen_random_uuid(), ${START}, ${END})`,
      );
    });
    await withAdmin(async (tx) => {
      await expectTenantIsolation(
        tx,
        'time_signoff_policies',
        (tenant) => tx`insert into time_signoff_policies (tenant_id, version, attestation, deadline_days, reminders_enabled, reminder_every_days, close_mode, close_requires)
                       values (${tenant}, 1, ${ATTEST}, 3, true, 2, 'warn', 'signed')`.then(() => undefined),
        (tenant) => tx`insert into time_signoff_policies (tenant_id, version, attestation, deadline_days, reminders_enabled, reminder_every_days, close_mode, close_requires)
                       values (${tenant}, 2, ${ATTEST}, 3, true, 2, 'warn', 'signed')`,
      );
    });
  });
});

describe('payroll close', () => {
  it('block refuses the close until every member with time has signed; warn and off do not', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      const close = () => tx<{ id: string }[]>`select app.close_pay_period(${START}::date, ${END}::date, '{}'::jsonb, '[]'::jsonb) as id`;
      await withPolicy(tx, w, { closeMode: 'block', requires: 'signed' });
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => {
        const check = await tx<{ close_mode: string; member_id: string; status: string }[]>`select * from app.time_signoff_close_check(${START}::date, ${END}::date)`;
        expect(check.map((c) => c.member_id).sort()).toEqual([w.subject.m, w.elsewhere.m, w.captain.m].sort());
        await expectDbError(tx, /Cannot close: 3 members have not signed/, close);
      });
      for (const [p, name] of [[w.subject, 'Sam'], [w.elsewhere, 'Eli'], [w.captain, 'Cap']] as const) {
        await asUser(tx, { sub: p.u, tenant_id: w.t }, async () => sign(tx, await allVerified(tx, p.m), `${name} Medic`));
      }
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => {
        expect((await tx`select * from app.time_signoff_close_check(${START}::date, ${END}::date)`).length).toBe(0);
        await close();
      });
    });
  });

  it('block on approved waits for the whole chain; warn never blocks', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w, { closeMode: 'block', requires: 'approved', steps: [{ label: 'Chief', scope: 'department' }] });
      for (const [p, name] of [[w.subject, 'Sam'], [w.elsewhere, 'Eli'], [w.captain, 'Cap']] as const) {
        const sub = await asUser(tx, { sub: p.u, tenant_id: w.t }, async () => (await sign(tx, await allVerified(tx, p.m), `${name} Medic`))[0]!.id);
        if (p !== w.captain) await asUser(tx, { sub: w.chief.u, tenant_id: w.t }, () => decide(tx, sub, 'approve'));
      }
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, async () => {
        await expectDbError(tx, /Cannot close: 1 member has not had approved/, () => tx`select app.close_pay_period(${START}::date, ${END}::date, '{}'::jsonb, '[]'::jsonb)`);
        await savePolicy(tx, { closeMode: 'warn' });
        await tx`select app.close_pay_period(${START}::date, ${END}::date, '{}'::jsonb, '[]'::jsonb)`;
      });
    });
  });
});

describe('reminders', () => {
  it('reminds members with time who have not signed, once per interval, and never after they sign', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w, { every: 3 });
      const send = async () => (await tx<{ n: number }[]>`select app.send_time_signoff_reminders(${w.t}, ${START}::date, ${END}::date) as n`)[0]!.n;
      expect(await send()).toBe(3); // subject, elsewhere, captain (idle has no time)
      expect(await send()).toBe(0);
      const [n] = await tx<{ title: string; body: string }[]>`select title, body from notifications where member_id = ${w.subject.m} and kind = 'timesheet'`;
      expect(n!.title).toBe('Your time sheet is overdue'); // the period ended long ago
      // Pretend the last reminder went out 3 days ago; the signed member gets no new one.
      await asUser(tx, { sub: w.subject.u, tenant_id: w.t }, async () => sign(tx, await allVerified(tx, w.subject.m)));
      await tx`alter table time_signoff_reminders disable trigger append_only`;
      await tx`update time_signoff_reminders set sent_on = sent_on - 3 where tenant_id = ${w.t}`;
      await tx`alter table time_signoff_reminders enable trigger append_only`;
      expect(await send()).toBe(2);
      // Turned off: nothing.
      await withPolicy(tx, w, { reminders: false });
      await tx`alter table time_signoff_reminders disable trigger append_only`;
      await tx`update time_signoff_reminders set sent_on = sent_on - 10 where tenant_id = ${w.t}`;
      await tx`alter table time_signoff_reminders enable trigger append_only`;
      expect(await send()).toBe(0);
    });
  });

  it('only payroll of the same department may trigger them by hand', async () => {
    await withAdmin(async (tx) => {
      const w = await world(tx);
      await withPolicy(tx, w);
      await asUser(tx, { sub: w.chief.u, tenant_id: w.t }, () =>
        expectDbError(tx, /pay\.manage required/, () => tx`select app.send_time_signoff_reminders(${w.t}, ${START}::date, ${END}::date)`));
      const other = await createTenant(tx, 'Other');
      await asUser(tx, { sub: w.payroll.u, tenant_id: w.t }, () =>
        expectDbError(tx, /pay\.manage required/, () => tx`select app.send_time_signoff_reminders(${other}, ${START}::date, ${END}::date)`));
    });
  });
});
