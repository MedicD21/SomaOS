import 'server-only';
import { localDateOf, type CeRules } from '@soma/schedule-engine';
import type { Tx } from '@/server/db';
import {
  buildRenewals,
  type ClassCreditRow, type CreditLineRow, type CredentialRow, type OverrideRow, type PlannedRow, type ProfileRow, type Renewal,
} from './ce-resolve';

export type Bucket = { id: string; key: string; label: string; kind: 'component' | 'topic'; description: string | null; archived: boolean };
export type CourseCredit = { courseId: string; courseLabel: string; courseNumber: string | null; deliveryFormat: string | null; archived: boolean; lines: CreditLineRow[] };
export type ProfileVersionRow = ProfileRow & { credentialLabel: string; approvedAt: string | null; createdAt: string };

export type CeConfig = { buckets: Bucket[]; profiles: ProfileVersionRow[]; courseCredits: CourseCredit[] };

/** Buckets, every profile version and each course's current credit lines. RLS limits reads to catalog readers. */
export async function loadCeConfig(tx: Tx): Promise<CeConfig> {
  const buckets = await tx<Bucket[]>`
    select id, key, label, kind, description, archived_at is not null as archived from ce_buckets order by archived_at nulls first, kind, label`;
  const profiles = await tx<ProfileVersionRow[]>`
    select p.id, p.key, p.label, p.version, p.status, p.rules, p.is_example as "isExample", p.notes, p.source_ref as "sourceRef",
           p.credential_type_id as "credentialTypeId", ct.label as "credentialLabel",
           p.effective_from::text as "effectiveFrom", p.effective_to::text as "effectiveTo",
           p.approved_at::text as "approvedAt", p.created_at::text as "createdAt"
    from ce_profiles p join credential_types ct on ct.id = p.credential_type_id
    order by p.archived_at nulls first, p.label, p.key, p.version desc`;
  const courses = await tx<{ courseId: string; courseLabel: string; courseNumber: string | null; deliveryFormat: string | null; archived: boolean; lines: CreditLineRow[] | null }[]>`
    select c.id as "courseId", c.label as "courseLabel", c.ce_course_number as "courseNumber", c.delivery_format as "deliveryFormat",
           c.archived_at is not null as archived,
           (select jsonb_agg(jsonb_build_object('profileKey', cc.profile_key, 'component', cc.component_key, 'topic', cc.topic_key, 'hours', cc.hours::float8) order by cc.position)
            from ce_course_credits cc where cc.course_id = c.id and cc.archived_at is null) as lines
    from training_courses c order by c.archived_at nulls first, c.label`;
  return {
    buckets: [...buckets],
    profiles: [...profiles],
    courseCredits: courses.map((c) => ({ ...c, lines: c.lines ?? [] })),
  };
}

const num = (v: string | number | null) => (v === null ? null : Number(v));
const lines = (v: { profileKey: string | null; component: string; topic: string | null; hours: string | number | null }[]): CreditLineRow[] =>
  v.map((l) => ({ profileKey: l.profileKey, component: l.component, topic: l.topic, hours: num(l.hours) }));

export type RenewalData = {
  today: string;
  renewals: Renewal[];
  classes: ClassCreditRow[];
  overrides: OverrideRow[];
  bucketLabels: Record<string, string>;
};

/** Renewals for the given members (the database returns only members the caller may see). */
export async function loadRenewals(tx: Tx, tz: string, memberIds: string[]): Promise<RenewalData> {
  const today = localDateOf(new Date(), tz);
  const bucketLabels = Object.fromEntries((await tx<{ key: string; label: string }[]>`select key, label from ce_buckets`).map((b) => [b.key, b.label]));
  if (memberIds.length === 0) return { today, renewals: [], classes: [], overrides: [], bucketLabels };

  const credentials = (await tx<{ member_id: string; credential_id: string; type_id: string; type_label: string; number: string | null; issued_on: string; expires_on: string | null }[]>`
    select member_id, credential_id, type_id, type_label, number, issued_on::text, expires_on::text from app.ce_renewal_credentials(${memberIds}::uuid[])`)
    .map((r): CredentialRow => ({ memberId: r.member_id, credentialId: r.credential_id, typeId: r.type_id, typeLabel: r.type_label, number: r.number, issuedOn: r.issued_on, expiresOn: r.expires_on }));

  const profiles = await tx<ProfileRow[]>`
    select id, key, label, version, status, rules, is_example as "isExample", notes, source_ref as "sourceRef",
           credential_type_id as "credentialTypeId", effective_from::text as "effectiveFrom", effective_to::text as "effectiveTo"
    from ce_profiles where archived_at is null`;

  const classes = (await tx<{
    member_id: string; enrollment_id: string; attendance_id: string; session_id: string; session_title: string; course_id: string; course_label: string;
    course_number: string | null; delivery_format: string | null; credited_on: string; hours: string; attendance_status: string; note: string | null;
    instructor_name: string | null; marked_by_name: string; marked_at: Date; corrections: number; credit_lines: Parameters<typeof lines>[0];
  }[]>`
    select member_id, enrollment_id, attendance_id, session_id, session_title, course_id, course_label, course_number, delivery_format,
           credited_on::text as credited_on, hours::text as hours, attendance_status, note, instructor_name, marked_by_name, marked_at,
           corrections, credit_lines
    from app.ce_class_credits(${memberIds}::uuid[])`)
    .map((r): ClassCreditRow => ({
      memberId: r.member_id, enrollmentId: r.enrollment_id, attendanceId: r.attendance_id, sessionId: r.session_id, sessionTitle: r.session_title,
      courseId: r.course_id, courseLabel: r.course_label, courseNumber: r.course_number, deliveryFormat: r.delivery_format,
      creditedOn: r.credited_on, hours: Number(r.hours), attendanceStatus: r.attendance_status, note: r.note,
      instructorName: r.instructor_name, markedByName: r.marked_by_name, markedAt: r.marked_at.toISOString(), corrections: r.corrections,
      creditLines: lines(r.credit_lines),
    }));

  const overrides = (await tx<{ id: string; seq: string; member_id: string; enrollment_id: string; profile_key: string; action: OverrideRow['action']; lines: Parameters<typeof lines>[0]; reason: string; created_by_name: string; created_at: Date }[]>`
    select * from app.ce_overrides(${memberIds}::uuid[])`)
    .map((r): OverrideRow => ({
      id: r.id, seq: Number(r.seq), memberId: r.member_id, enrollmentId: r.enrollment_id, profileKey: r.profile_key, action: r.action,
      lines: lines(r.lines), reason: r.reason, createdByName: r.created_by_name, createdAt: r.created_at.toISOString(),
    }));

  const planned = (await tx<{ member_id: string; session_id: string; session_title: string; starts_on: string; hours: string; credit_lines: Parameters<typeof lines>[0] }[]>`
    select member_id, session_id, session_title, starts_on::text, hours, credit_lines from app.ce_planned_classes(${memberIds}::uuid[])`)
    .map((r): PlannedRow => ({ memberId: r.member_id, sessionId: r.session_id, sessionTitle: r.session_title, startsOn: r.starts_on, hours: Number(r.hours), creditLines: lines(r.credit_lines) }));

  const renewals = buildRenewals({ credentials, profiles: profiles.map((p) => ({ ...p, rules: p.rules as CeRules })), classes, overrides, planned, today });
  return { today, renewals, classes, overrides, bucketLabels };
}

/** Members whose renewals the caller may see (themselves, a unit, or everyone; the database decides). */
export async function loadRenewalMembers(tx: Tx, unitId: string | null): Promise<{ id: string; name: string }[]> {
  return (await tx<{ member_id: string; name: string }[]>`select member_id, name from app.training_compliance_members(${unitId})`).map((m) => ({ id: m.member_id, name: m.name }));
}
