# Leave engine and leave setup wizard

**Source:** owner direction 2026-11-28 (generic, configurable for any department; every section configured through a
wizard) and the gap list in `docs/research/06-current-systems.md` §5 (items 4 and 5: anniversary lump grants, carryover
limited by age with approval, use-count limits).

**Goal:** the leave engine can express use-count limits, anniversary grants, an annual front-load on any date,
accrual on hours in paid status, and age-based expiry (FIFO, optional approval), and leave is set up through a wizard.

## Tasks
- [x] 1. Engine (`packages/schedule-engine/src/accrual.ts`, `simulate.ts`, `describe.ts`) with tests written first
  (`tests/accrual-rules.test.ts`): `anniversaryGrants`, `annual_front_load.on`, `per_hours_worked.basis`, `ageExpiry`
  (FIFO lots), `checkUseLimit` / `usePeriodRange`; projection shows grants and age expiry; `periodsInAYear`.
- [x] 2. Validators (`leave.ts`, `wizards.ts`) with tests: new policy fields (optional), leave type use limits, wizard
  step schemas.
- [x] 3. Migration `20261128000300_leave_engine.sql` with `packages/db/tests/leave-engine.test.ts`: use-limit columns and
  checks, `app.request_leave` enforcement, `leave_expiry_reviews` (RLS read own/leave viewers, no direct writes, audit,
  no deletes) and `app.decide_leave_expiry`.
- [x] 4. Worker (`leave-accrual.ts`): paid leave hours for paid-status tiers, age expiry per period (ledger or held review).
- [x] 5. Web: rule workbench editors for the new fields, one-year simulation with paid leave hours, leave setup wizard
  (`/admin/leave/setup`), overview page, held-expiry decisions, use-limit forms; registry entries.
- [x] 6. Docs: "Leave engine and leave setup" in `DEVELOPMENT.md`.

## Defaults applied (change any of them in review)
- A "use" is a pending or approved request of the type; denied and cancelled do not count. The window is chosen by the
  request's start date.
- "Paid leave" for the paid-status basis = shifts freed by approved leave whose type draws from a bank. Balance-free
  types (FMLA) count as unpaid.
- Anniversary grants are not held back by the waiting period and are not prorated; the employment-type fraction and the
  cap apply.
- Age expiry runs at the end of each accrual period. Kept hours are permanent (they are taken from the oldest lots and
  never proposed again). Expiring a held review removes at most the current balance and is dated the decision day.
- The policies step requires every active bank to have a saved draft or an approved policy; approving stays optional.

## Known limits
- A reversal (cancelled leave) forms a new lot dated at the reversal rather than restoring the original lot's age.
- The wizard does not edit leave limits (they stay on `/admin/leave`).
