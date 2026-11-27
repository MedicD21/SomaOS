import { describe, expect, it } from 'vitest';
import {
  addMemberWizardSchema,
  departmentBasicsStepSchema,
  memberCredentialsStepSchema,
  memberIdentityStepSchema,
  memberPlacementStepSchema,
} from '../src';

const U = '5b8a6f3c-1f1e-4c1a-9a55-2f1b8f0c9d11';

describe('add member wizard schemas', () => {
  it('identity needs names and a known employment type; blanks become null', () => {
    const r = memberIdentityStepSchema.safeParse({ firstName: 'Ann', lastName: 'Able', email: '', employmentType: 'volunteer' });
    expect(r.success && r.data.email).toBe(null);
    expect(memberIdentityStepSchema.safeParse({ firstName: '', lastName: 'Able', employmentType: 'volunteer' }).success).toBe(false);
    expect(memberIdentityStepSchema.safeParse({ firstName: 'A', lastName: 'B', employmentType: 'pirate' }).success).toBe(false);
  });

  it('placement: a station needs a start date and a shift needs a station', () => {
    const noDate = memberPlacementStepSchema.safeParse({ orgUnitId: U, effectiveFrom: '' });
    expect(noDate.success).toBe(false);
    expect(noDate.error?.issues[0]?.path).toEqual(['effectiveFrom']);
    const shiftOnly = memberPlacementStepSchema.safeParse({ shiftId: U });
    expect(shiftOnly.error?.issues[0]?.path).toEqual(['orgUnitId']);
    expect(memberPlacementStepSchema.safeParse({ rankId: '', orgUnitId: '', shiftId: '' }).success).toBe(true);
  });

  it('credentials need a type and an issue date', () => {
    expect(memberCredentialsStepSchema.safeParse({ credentials: [{ typeId: U, issuedOn: '2026-01-02' }] }).success).toBe(true);
    const bad = memberCredentialsStepSchema.safeParse({ credentials: [{ typeId: '', issuedOn: '' }] });
    expect(bad.error?.issues.map((i) => i.path.join('.'))).toEqual(['credentials.0.typeId', 'credentials.0.issuedOn']);
  });

  it('the whole submission refuses an invitation without an email and station roles without a station', () => {
    const base = { identity: { firstName: 'A', lastName: 'B', employmentType: 'volunteer' }, placement: {} };
    const r = addMemberWizardSchema.safeParse({ ...base, invite: { sendInvite: true }, roles: { roleIds: [U], scope: 'station' } });
    expect(r.error?.issues.map((i) => i.path.join('.')).sort()).toEqual(['invite.sendInvite', 'roles.scope']);
    const ok = addMemberWizardSchema.safeParse(base);
    expect(ok.success && ok.data.roles).toEqual({ roleIds: [], scope: 'department' });
  });
});

describe('department setup schemas', () => {
  it('basics needs a name and a real time zone', () => {
    expect(departmentBasicsStepSchema.safeParse({ name: 'Test FD', timezone: 'America/Chicago', terminology: { shift: 'Platoon' } }).success).toBe(true);
    expect(departmentBasicsStepSchema.safeParse({ name: 'Test FD', timezone: 'Mars/Base' }).success).toBe(false);
  });
});
