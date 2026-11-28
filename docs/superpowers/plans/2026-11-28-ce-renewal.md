# CE renewal tracking (built) — profiles, automatic course credit, member view, audit trail, training setup wizard

Builds §2 of `2026-11-27-leave-audience-and-ce-renewal.md` on the wizard foundation (`2026-11-28-admin-wizards-foundation.md`).
Developer notes: `docs/DEVELOPMENT.md` → "CE renewal tracking".

## Done
- [x] Pure engine `ceRenewalStatus`, `pickCeProfileVersion`, `ceRulesComplete`, `ceRulesProblems` + tests.
- [x] Migration `20261128000600_ce_renewal.sql`: buckets, versioned profiles (draft → approve with source, frozen once
  approved), course credit lines, append-only overrides, batched scoped reads. RLS, audit, isolation tests.
- [x] Validators (`ce.ts`) + tests. Templates: EXAMPLE buckets and unverified draft profiles (all figures blank).
- [x] `/admin/training` converted to an overview; `/admin/training/setup` wizard: categories → credit buckets → courses and
  their CE credit → renewal profiles (draft/approve) → requirements → review.
- [x] `/training/renewals` (mine + everyone in scope with filters), `/training/renewals/[member]` (progress bars, what is
  still needed, classes that counted, booked classes, days to expiry, audit trail with evidence and override history,
  override form) and CSV/PDF export.

## Defaults applied (owner questions in the source plan §2.7 stay open)
- Credit buckets get their own wizard step before courses (courses map to buckets).
- Overrides need department-wide `training.attendance.manage` (no new permission).
- Due soon = 90 days; at risk = booked matching classes cannot cover the shortfall within 180 days.
- The profile version used is the one in effect on the credential's expiry date.

## Not built (follow-ups)
- External (outside) CE certificates with officer review and file evidence (§2.2 item 4).
- Renewal reminders through the training reminder worker (§2.5 task 6).
- CAPCE AMS export, registry ID per member, NinthBrain CE history import.
