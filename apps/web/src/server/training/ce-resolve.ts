import {
  ceRenewalStatus, pickCeProfileVersion,
  type CeCredit, type CeCreditMapping, type CeProfileVersion, type CeRenewalResult, type CeRules, type IsoDate,
} from '@soma/schedule-engine';

/**
 * Pure glue between the database rows and the renewal engine (no server-only import, so it is unit-tested).
 * Course credit lines carry an optional profile key: a line with no key counts for every profile. The newest
 * administrator override for (class, profile) replaces the course's lines ('assign'), removes the class ('exclude')
 * or restores the course's lines ('auto').
 */

export type CreditLineRow = { profileKey: string | null; component: string; topic: string | null; hours: number | null };

export type ClassCreditRow = {
  memberId: string; enrollmentId: string; attendanceId: string; sessionId: string; sessionTitle: string;
  courseId: string; courseLabel: string; courseNumber: string | null; deliveryFormat: string | null;
  creditedOn: IsoDate; hours: number; attendanceStatus: string; note: string | null;
  instructorName: string | null; markedByName: string; markedAt: string; corrections: number; creditLines: CreditLineRow[];
};

export type OverrideRow = {
  id: string; seq: number; memberId: string; enrollmentId: string; profileKey: string; action: 'assign' | 'exclude' | 'auto';
  lines: CreditLineRow[]; reason: string; createdByName: string; createdAt: string;
};

export type PlannedRow = { memberId: string; sessionId: string; sessionTitle: string; startsOn: IsoDate; hours: number; creditLines: CreditLineRow[] };

export type CredentialRow = { memberId: string; credentialId: string; typeId: string; typeLabel: string; number: string | null; issuedOn: IsoDate; expiresOn: IsoDate | null };

export type ProfileRow = CeProfileVersion & {
  key: string; label: string; credentialTypeId: string; rules: CeRules; isExample: boolean; notes: string | null; sourceRef: string | null;
};

/** The lines of a course that apply to one profile. */
export function linesFor(lines: CreditLineRow[], profileKey: string): CeCreditMapping[] {
  return lines.filter((l) => l.profileKey === null || l.profileKey === profileKey).map((l) => ({ component: l.component, topic: l.topic, hours: l.hours }));
}

/** The override in force for each (enrollment, profile): the newest row. */
export function currentOverrides(rows: OverrideRow[]): Map<string, OverrideRow> {
  const out = new Map<string, OverrideRow>();
  for (const r of [...rows].sort((a, b) => a.seq - b.seq)) out.set(`${r.enrollmentId}|${r.profileKey}`, r);
  return out;
}

/** One member's class credits as the engine sees them for one profile. */
export function creditsForProfile(classes: ClassCreditRow[], overrides: Map<string, OverrideRow>, profileKey: string): CeCredit[] {
  return classes.map((c) => {
    const o = overrides.get(`${c.enrollmentId}|${profileKey}`);
    const base: CeCredit = {
      id: c.enrollmentId, kind: 'class', date: c.creditedOn, title: c.sessionTitle, hours: c.hours, format: c.deliveryFormat,
      mapping: linesFor(c.creditLines, profileKey),
    };
    if (o?.action === 'assign') return { ...base, mapping: o.lines.map((l) => ({ component: l.component, topic: l.topic, hours: l.hours })), overridden: true };
    if (o?.action === 'exclude') return { ...base, excludedReason: o.reason };
    return base;
  });
}

export type Renewal = {
  memberId: string;
  credential: CredentialRow;
  profile: ProfileRow;
  /** The profile is a draft (never approved) or an unedited example. */
  provisional: boolean;
  result: CeRenewalResult;
  /** Booked classes that carry credit for this profile before the window ends. */
  planned: PlannedRow[];
};

/**
 * Every renewal for every member: one per (member credential, profile attached to its type). The profile version is
 * the one in effect on the credential's expiry date (today for a credential that never expires).
 */
export function buildRenewals(input: {
  credentials: CredentialRow[]; profiles: ProfileRow[]; classes: ClassCreditRow[]; overrides: OverrideRow[]; planned: PlannedRow[]; today: IsoDate;
}): Renewal[] {
  const byKey = new Map<string, ProfileRow[]>();
  for (const p of input.profiles) {
    if (p.status === 'archived') continue;
    byKey.set(p.key, [...(byKey.get(p.key) ?? []), p]);
  }
  const overrides = currentOverrides(input.overrides);
  const out: Renewal[] = [];
  for (const cred of input.credentials) {
    for (const versions of byKey.values()) {
      if (versions[0]!.credentialTypeId !== cred.typeId) continue;
      const profile = pickCeProfileVersion(versions, cred.expiresOn ?? input.today);
      if (!profile) continue;
      const classes = input.classes.filter((c) => c.memberId === cred.memberId);
      const end = cred.expiresOn;
      const planned = input.planned.filter((p) => p.memberId === cred.memberId && linesFor(p.creditLines, profile.key).length > 0 && (end === null || p.startsOn <= end));
      const result = ceRenewalStatus({
        rules: profile.rules,
        window: { start: cred.issuedOn, end },
        credits: creditsForProfile(classes, overrides, profile.key),
        today: input.today,
        plannedHours: planned.reduce((s, p) => s + p.hours, 0),
      });
      out.push({ memberId: cred.memberId, credential: cred, profile, provisional: profile.status !== 'approved' || profile.isExample, result, planned });
    }
  }
  return out.sort((a, b) => a.credential.typeLabel.localeCompare(b.credential.typeLabel) || a.profile.label.localeCompare(b.profile.label));
}

export const STATUS_LABEL: Record<string, string> = {
  met: 'Complete', on_track: 'On track', due_soon: 'Due soon', at_risk: 'At risk', lapsed: 'Lapsed',
};
export const STATUS_ORDER: Record<string, number> = { lapsed: 0, at_risk: 1, due_soon: 2, on_track: 3, met: 4 };

const cell = (v: string | number | null | undefined): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/**
 * The audit sheet for one renewal as CSV: one row per allocation line (and per hour not counted), with the class's
 * evidence, followed by the override history. Free text starting with = + - @ is defused.
 */
export function renewalAuditCsv(r: Renewal, memberName: string, classes: ClassCreditRow[], overrides: OverrideRow[], bucketLabel: (k: string) => string): string {
  const out: string[] = [];
  out.push(['Member', 'Credential', 'Number', 'Issued', 'Expires', 'Profile', 'Version', 'Profile status', 'Renewal status', 'Hours earned', 'Hours required'].join(','));
  out.push([cell(memberName), cell(r.credential.typeLabel), cell(r.credential.number), r.credential.issuedOn, r.credential.expiresOn ?? '', cell(r.profile.label),
    r.profile.version, r.provisional ? 'not approved' : 'approved', STATUS_LABEL[r.result.status], r.result.total.earned, r.result.total.required ?? 'blank'].join(','));
  out.push('');
  out.push(['Date', 'Class', 'Course', 'Course number', 'Format', 'Hours attended', 'Counted toward', 'Topic', 'Hours', 'How', 'Instructor', 'Marked by', 'Marked at', 'Corrections'].join(','));
  const byId = new Map(classes.map((c) => [c.enrollmentId, c]));
  for (const cr of r.result.credits) {
    const c = byId.get(cr.credit.id);
    const evidence = [cell(c?.instructorName), cell(c?.markedByName), cell(c?.markedAt), c?.corrections ?? ''];
    const head = [cr.credit.date, cell(cr.credit.title), cell(c?.courseLabel), cell(c?.courseNumber), cell(cr.credit.format), cr.credit.hours];
    for (const l of cr.lines) {
      const how = l.via === 'overflow' ? `surplus from ${bucketLabel(l.from ?? '')}` : l.via === 'override' ? 'administrator override' : 'course credit';
      out.push([...head, cell(bucketLabel(l.component)), cell(l.topic ? bucketLabel(l.topic) : ''), l.hours, cell(how), ...evidence].join(','));
    }
    for (const n of cr.notCounted) out.push([...head, 'Not counted', '', n.hours, cell(n.reason), ...evidence].join(','));
  }
  const mine = overrides.filter((o) => o.profileKey === r.profile.key && byId.has(o.enrollmentId));
  if (mine.length) {
    out.push('');
    out.push(['Override at', 'Class', 'Action', 'Lines', 'Reason', 'By'].join(','));
    for (const o of mine) {
      const lines = o.lines.map((l) => `${bucketLabel(l.component)}${l.topic ? `/${bucketLabel(l.topic)}` : ''} ${l.hours ?? 'all'} h`).join('; ');
      out.push([o.createdAt, cell(byId.get(o.enrollmentId)?.sessionTitle), o.action, cell(lines), cell(o.reason), cell(o.createdByName)].join(','));
    }
  }
  return `${out.join('\r\n')}\r\n`;
}
