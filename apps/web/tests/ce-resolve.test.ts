import { describe, expect, it } from 'vitest';
import { renderPdf } from '@/server/pdf';
import { buildRenewals, creditsForProfile, currentOverrides, linesFor, renewalAuditCsv, type ClassCreditRow, type OverrideRow, type ProfileRow } from '@/server/training/ce-resolve';
import { ceError } from '@/server/training/ce-errors';
import { ActionError } from '@/server/errors';

const RULES = { totalHours: 4, components: [{ key: 'core', label: 'Core', hours: 2 }, { key: 'local', label: 'Local', hours: 2 }], caps: [], overflow: null };
const profile = (over: Partial<ProfileRow> = {}): ProfileRow => ({
  id: 'p1', key: 'medic', label: 'Medic renewal', version: 1, status: 'approved', effectiveFrom: '2020-01-01', effectiveTo: null,
  credentialTypeId: 'type-medic', rules: RULES, isExample: false, notes: null, sourceRef: 'Handbook', ...over,
});
const cls = (over: Partial<ClassCreditRow> = {}): ClassCreditRow => ({
  memberId: 'm1', enrollmentId: 'e1', attendanceId: 'a1', sessionId: 's1', sessionTitle: '=Cardio class', courseId: 'c1', courseLabel: 'Cardio',
  courseNumber: 'CN-1', deliveryFormat: 'F1', creditedOn: '2026-02-01', hours: 2, attendanceStatus: 'attended', note: null,
  instructorName: 'Doe, Jo', markedByName: 'Smith, Al', markedAt: '2026-02-01T18:00:00.000Z', corrections: 0,
  creditLines: [{ profileKey: null, component: 'core', topic: null, hours: null }], ...over,
});
const credential = { memberId: 'm1', credentialId: 'cr1', typeId: 'type-medic', typeLabel: 'Paramedic', number: null, issuedOn: '2025-04-01', expiresOn: '2027-03-31' };
const override = (over: Partial<OverrideRow>): OverrideRow => ({
  id: 'o', seq: 1, memberId: 'm1', enrollmentId: 'e1', profileKey: 'medic', action: 'exclude', lines: [], reason: 'Duplicate entry', createdByName: 'Smith, Al', createdAt: '2026-03-01T00:00:00.000Z', ...over,
});

describe('resolving course credit per profile', () => {
  it('keeps lines for every profile and for this profile only', () => {
    const lines = [{ profileKey: null, component: 'core', topic: null, hours: 1 }, { profileKey: 'other', component: 'local', topic: null, hours: 1 }, { profileKey: 'medic', component: 'local', topic: null, hours: null }];
    expect(linesFor(lines, 'medic')).toEqual([{ component: 'core', topic: null, hours: 1 }, { component: 'local', topic: null, hours: null }]);
  });

  it('the newest override wins; auto restores the course lines', () => {
    const rows = [override({ seq: 1, action: 'exclude' }), override({ seq: 3, action: 'auto' }), override({ seq: 2, action: 'assign', lines: [{ profileKey: null, component: 'local', topic: null, hours: null }] })];
    const current = currentOverrides(rows);
    expect(current.get('e1|medic')!.action).toBe('auto');
    expect(creditsForProfile([cls()], current, 'medic')[0]!.mapping).toEqual([{ component: 'core', topic: null, hours: null }]);
    const assigned = creditsForProfile([cls()], currentOverrides(rows.slice(0, 1).concat(rows[2]!)), 'medic')[0]!;
    expect(assigned).toMatchObject({ overridden: true, mapping: [{ component: 'local', topic: null, hours: null }] });
    expect(creditsForProfile([cls()], currentOverrides([override({})]), 'medic')[0]!.excludedReason).toBe('Duplicate entry');
  });
});

describe('buildRenewals', () => {
  it('one renewal per credential and profile of its type; draft or example profiles are provisional', () => {
    const rs = buildRenewals({ credentials: [credential], profiles: [profile(), profile({ id: 'p2', key: 'state', label: 'State', status: 'draft', effectiveFrom: null })], classes: [cls()], overrides: [], planned: [], today: '2026-06-01' });
    expect(rs.map((r) => [r.profile.key, r.provisional])).toEqual([['medic', false], ['state', true]]);
    expect(rs[0]!.result.total.earned).toBe(2);
    expect(buildRenewals({ credentials: [credential], profiles: [profile({ isExample: true })], classes: [], overrides: [], planned: [], today: '2026-06-01' })[0]!.provisional).toBe(true);
  });

  it('ignores archived profiles and profiles for other credential types', () => {
    const rs = buildRenewals({ credentials: [credential], profiles: [profile({ status: 'archived' }), profile({ key: 'x', credentialTypeId: 'type-other' })], classes: [], overrides: [], planned: [], today: '2026-06-01' });
    expect(rs).toEqual([]);
  });

  it('counts only booked classes with credit for the profile before expiry', () => {
    const planned = [
      { memberId: 'm1', sessionId: 'a', sessionTitle: 'A', startsOn: '2026-07-01', hours: 3, creditLines: [{ profileKey: null, component: 'core', topic: null, hours: null }] },
      { memberId: 'm1', sessionId: 'b', sessionTitle: 'B', startsOn: '2027-05-01', hours: 3, creditLines: [{ profileKey: null, component: 'core', topic: null, hours: null }] },
      { memberId: 'm1', sessionId: 'c', sessionTitle: 'C', startsOn: '2026-07-01', hours: 3, creditLines: [] },
    ];
    const [r] = buildRenewals({ credentials: [credential], profiles: [profile()], classes: [], overrides: [], planned, today: '2026-06-01' });
    expect(r!.planned.map((p) => p.sessionId)).toEqual(['a']);
  });
});

describe('exports', () => {
  it('CSV lists every allocation line with evidence and defuses formulas', () => {
    const [r] = buildRenewals({ credentials: [credential], profiles: [profile()], classes: [cls()], overrides: [override({ action: 'auto', reason: 'Checked' })], planned: [], today: '2026-06-01' });
    const csv = renewalAuditCsv(r!, 'Medic, Pat', [cls()], [override({ action: 'auto', reason: 'Checked' })], (k) => ({ core: 'Core', local: 'Local' })[k] ?? k);
    expect(csv).toContain("2026-02-01,'=Cardio class,Cardio,CN-1,F1,2,Core,,2,course credit,\"Doe, Jo\",\"Smith, Al\"");
    expect(csv).toContain('Override at,Class,Action,Lines,Reason,By');
    expect(csv).toContain('auto');
  });

  it('PDF is a well-formed document with one page per screenful', () => {
    const pdf = Buffer.from(renderPdf([{ text: 'Title (draft) \\ é', bold: true }, ...Array.from({ length: 80 }, (_, i) => ({ text: `Line ${i}` }))], 'Footer'));
    const s = pdf.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('(Title \\(draft\\) \\\\ é) Tj');
    expect(s).toMatch(/\/Count 2 >>/);
    expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
  });
});

describe('error messages', () => {
  it('passes CE messages through and leaves others alone', () => {
    expect(ceError(new Error('Fill in every hour figure before approving'))).toBeInstanceOf(ActionError);
    expect((ceError(new Error('You cannot change how your own CE counts')) as Error).message).toBe('You cannot change how your own CE counts');
    const other = new Error('something internal');
    expect(ceError(other)).toBe(other);
  });
});
