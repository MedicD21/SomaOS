# SomaOS — Development Guide

## Prerequisites
- Node 22 (`.nvmrc`), pnpm 10
- Docker (for the local Supabase stack)

## First run
```bash
pnpm install
pnpm db:start        # local Supabase: Postgres, Auth, Storage, Mailpit
pnpm db:reset        # apply migrations + seed "Demo Fire Rescue"
pnpm env:local       # write apps/web/.env.local and apps/worker/.env.local
pnpm -F @soma/web dev     # http://localhost:3000
pnpm -F @soma/worker start   # background jobs (email, invites)
```

Dev logins (local only):

| Email | Password | Notes |
|---|---|---|
| admin@soma.local | somadev123! | Department admin — enrolls TOTP MFA on first sign-in |
| member@soma.local | somadev123! | Plain member |

Local email: Mailpit at http://127.0.0.1:54324.

## Tests
| Command | What |
|---|---|
| `pnpm test:unit` | Pure package tests (no DB) |
| `pnpm test:db` | Database tests: RLS isolation, triggers, functions; worker jobs (needs `pnpm db:start`) |
| `pnpm -F @soma/web e2e` | Playwright end-to-end (resets + seeds the DB, builds and starts the app) |
| `pnpm lint` / `pnpm typecheck` | Static checks |

## How data access works
- **Supabase PostgREST is disabled** (`supabase/config.toml` → `[api] schemas = []`). Browsers never query tables directly.
- The web server verifies the Supabase session, then runs SQL with `withUserDb` / `withCtxDb`: a transaction that sets
  `role authenticated` and the user's JWT claims. **Row-level security applies to every query.**
- The JWT carries `tenant_id` (the active department), added by `public.custom_access_token_hook` only when the user
  has an *active* membership.
- App-level permission checks (`requirePermission`, `check`) run first; RLS is the backstop. Writes to admin tables also
  require the matching `admin.*` permission inside RLS (`app.has_permission`).
- Only `apps/worker` and test harnesses use the service role.
- The tenant claim counts only while the user has an **active** membership in an **active** department
  (`app.tenant_id()` re-checks on every statement), so suspending a member cuts access immediately.
- Database-side admin checks require **department-wide** grants (`app.has_permission_dept`), and nobody can grant a
  permission they do not hold themselves.
- Accounts are **invite-only** (`enable_signup = false`). An invitation is accepted explicitly by the owner of the
  verified invited email on `/invites` (`app.accept_invite`); nothing is linked automatically.
- **Production:** `SOMA_DB_URL` (web) must be a login role that is a member of `authenticated`, not a superuser, and a
  direct/session connection (postgres-js prepares statements; the transaction pooler on port 6543 needs `prepare: false`).
  The worker needs a privileged role (it reads `auth.users` and processes `jobs`).

## Adding a tenant-owned table (checklist)
1. Migration in `supabase/migrations/<timestamp>_<name>.sql`:
   - `tenant_id uuid not null references public.tenants(id) on delete cascade`
   - Composite FKs `(tenant_id, x_id) references x(tenant_id, id)` for every reference to another tenant table
   - `alter table ... enable row level security;`
   - `tenant_read` policy (`tenant_id = app.tenant_id()`) and a `tenant_write` policy that also checks the permission
   - `create trigger audit after insert or update or delete on public.<t> for each row execute function app.audit_trigger();`
2. Add any new permission to `packages/auth/src/permissions.ts`.
3. DB test in `packages/db/tests/` with an isolation test (`expectTenantIsolation`) and permission tests.
4. `rls-coverage.test.ts` fails if RLS or a tenant policy is missing.

## Configuration rules
- Effective-dated data uses half-open ranges `[from, to)`.
- Rule sets (pay, accruals, etc.) live in `config_versions` (versioned, effective-dated, approved versions immutable).
- Never hard-code regulatory numbers — store them as config/data.
- Customization is configuration, never per-department code.

## Scheduling (Phase 1a)

Design: `docs/superpowers/specs/2026-11-24-somaos-master-design.md` §5.9, §7. Plan:
`docs/superpowers/plans/2026-11-24-phase-1a-roster.md`.

### Concepts
- **Shift pattern** — a `config_versions` document (kind `schedule.pattern`), so it is versioned, effective-dated and
  approved like any other config. Payload (`ShiftPattern` in `@soma/schedule-engine`): `cycle` of `on`/`off` days,
  `shiftStart` (local `HH:MM`), `shiftHours`, `anchorDate`, `platoons` (shift key → day offset) and optional
  `kelly: { everyNthShift }`. Edit under **Admin → Scheduling → Patterns**: save a draft, then approve it with the date
  it takes effect.
- **Seat** — a position a unit must staff, with required credentials (`anyOf` groups) and a minimum rank. Defined under
  **Admin → Scheduling → Seats**.
- **Standing seat** — a member's regular seat, platoon and Kelly group, effective-dated. Setting a new one ends the
  current one. Set on the member's admin page.
- **Shift assignment** — one materialized shift on one seat. Exclusion constraints stop double-booking a person or a
  seat (`shift_assignments_seat_no_overlap`).
- **Credential type / member credential** — validity is N months, a fixed cycle end (NREMT EMT/AEMT/Paramedic **Mar 31**,
  EMR **Sep 30**) or never expires. The numbers live in template data, not engine code.

### Engine
`packages/schedule-engine` is pure (no DB, no framework): `expandPattern`, `planRegularRoster`, `credentialExpiry`,
`checkQualification`, `dueWarning`. Results carry `Explain` traces (rule + message) so the UI can say *why*. The web
server loads data with `withCtxDb` (RLS applies), calls the engine and writes results.

### Regenerating the roster
- **Roster** page → **Generate schedule** (needs `scheduling.config.manage`) creates regular and Kelly assignments from
  standing seats, at most 120 days at a time.
- Generation is idempotent: existing rows, including generated rows an officer cancelled, are not recreated or
  resurrected, and manual assignments are untouched.
- Approving a new pattern version supersedes future generated, still-scheduled shifts from its effective date
  (`supersedeGenerated`); generate again to recreate them from the new version. Separated members get nothing after
  their `separated_on` date.

### Credential gating and override
A member is qualified for a seat only if every required credential is valid **through the end of the shift**, not just
today (credential expiring 2026-03-31 does not cover a shift ending 2026-04-01 07:00). Filling an unqualified member is
a **hard block**. Someone holding `scheduling.qualification.override` for that unit may fill anyway by entering a reason
(at least 5 characters); the reason is stored on the assignment and audited.

### Expiry warnings
`apps/worker` runs `credential-expiry-scan` daily at 06:00 UTC. Warnings go out at 90/60/30/7 days (configurable per
credential type) and when a credential has expired, via `app.notify`; `last_warned_days` prevents repeats. The worker
inserts the first scan job on start if none is pending.

### Time and DST
Shifts are defined in local wall-clock time; the time zone is the seat's org unit's `timezone`, else the department's.
Actual hours come from real instants, so a 24-hour shift is 23 h across spring-forward and 25 h across fall-back. A local
start time that does not exist (02:30 on spring-forward) starts at the next valid instant.

## Leave and accruals (Phase 1b)

Design: master design §7.2. Plan: `docs/superpowers/plans/2026-11-24-phase-1b-leave.md`.

### Concepts
- **Leave bank** — a balance members draw from (Vacation, Sick, Compensatory time…). **Leave type** — what a member
  requests (Vacation, FMLA…). A type draws from one bank, or from none (balance-free types such as FMLA are only logged).
  A type's **audience** is `member` (anyone with `leave.request`) or `officer` (only holders of `leave.approve` or
  `leave.manage`; for admin, discipline and officer codes). Crew never see officer types on the request form, and
  `request_leave` refuses them. Both are managed under **Admin → Leave**.
- **Ledger** — a bank's balance is the sum of `leave_ledger` rows (`earn`, `use`, `reversal`, `adjust`, `expire`,
  `payout`; signed hours). The ledger is **append-only**: no API role can update, delete or truncate it. Mistakes are
  fixed with a new `adjust` or `reversal` row. Automated postings carry a `run_key` (unique per member and bank), which is
  what makes accrual runs idempotent.
- **Accrual policy** — one `config_versions` document per bank (kind `leave.accrual`, key = bank key), versioned and
  effective-dated like shift patterns: save a draft, preview it, approve it from a date.
- **Request** — a date range. Hours debited are the **scheduled wall-clock hours** of the member's scheduled, non-Kelly
  shifts whose local start date falls in the range (a 24-hour shift counts 24 even across a daylight-saving change).
  No scheduled shifts in the range means no request.

### Writing leave: only through database functions
Requests and the ledger have no direct write access. `app.request_leave`, `app.decide_leave`, `app.cancel_leave` and
`app.adjust_leave` run as the database owner and check the caller **in SQL**:

| Function | Who | Rules |
|---|---|---|
| `request_leave` | a member, for themselves (`leave.request`) | type's audience (officer types need `leave.approve`/`leave.manage`); lead time; enough balance after other pending requests unless the approved policy has `negativeAllowed` |
| `decide_leave` | someone with `leave.approve` whose grant covers the member | covers = department scope, or an org-unit subtree containing the member's station, and the grant's shift (if any) matches the member's shift. The member's place is their primary assignment, else their standing seat. **Nobody decides their own leave.** Balance is re-checked at approval. |
| `cancel_leave` | the member (before it starts) or an approver | approved leave is reversed once and its shifts restored; if a seat was refilled meanwhile it fails and nothing changes |
| `adjust_leave` | department-wide `leave.manage` | needs a note of at least 5 characters |

Approving cancels the member's scheduled shifts in the range (`cancelled_reason = 'Leave: <type>'`, linked by
`leave_request_id`), so the roster shows the vacancy; cancelling the leave puts them back.

### Accrual policy reference
Edit under **Admin → Leave → Accrual policies** with the guided form, or as JSON in its *Advanced JSON* view (both edit the
same document; see *Guided rule builder*). Example of the JSON:

```json
{
  "period": { "kind": "monthly" },
  "tiers": [
    { "fromYears": 0, "earn": { "method": "per_period", "hours": 10 } },
    { "fromYears": 5, "earn": { "method": "per_period", "hours": 14 } }
  ],
  "cap": 200,
  "waitingPeriodDays": 0,
  "prorateFirstPeriod": true,
  "fractionByEmploymentType": { "career_part_time": 0.5 },
  "negativeAllowed": false,
  "carryover": { "max": 40, "resetOn": "01-01" }
}
```

| Field | Meaning |
|---|---|
| `period` | `monthly`, or `{ "kind": "fixed_days", "days": 14, "anchor": "2026-01-02" }` for pay-period-style blocks |
| `tiers` | by whole years of service on the last day of the period; the first tier starts at 0 and years must increase |
| `earn.method` | `per_period` (`hours`), `per_hours_worked` (`perHours`, `earnHours`), `annual_front_load` (`hours`, credited in the period containing Jan 1), or `manual` (never accrues automatically — used for comp time) |
| `cap` | maximum balance; earning stops there (`null` = none). For comp time, 480 h is the usual public-safety ceiling but it is policy data |
| `waitingPeriodDays` | nothing accrues until hire date + N days |
| `prorateFirstPeriod` | scale `per_period` in the hire month by days employed |
| `fractionByEmploymentType` | e.g. part-time earns half |
| `negativeAllowed` | whether a request may take the balance below zero |
| `carryover` | on `resetOn` (MM-DD) hours above `max` expire (`max: null` = carry everything) |

Use **Preview** to see what a sample member would earn, with the reasons, before saving. **Starter values from the
department template are placeholders**: they are created as drafts and nothing accrues until an administrator edits and
approves them. Approving needs `leave.manage` and `admin.config.manage`. A policy may be approved from a past date: the
worker then catches up every completed period since then (up to two years back).

### Worker
`leave-accrual` runs daily at 06:00 UTC (and is queued when the worker starts). For each approved policy version it posts
the completed, unposted periods for each active member and applies carryover at each reset date, using the department's
local date. It uses the version that was effective for each period, skips separated members, and one failing member does
not stop the others (failures are reported when the run ends).

### Running the tests
Run `pnpm db:reset` before `pnpm test:db` if you have just run the end-to-end suite: the end-to-end tests generate rosters
in the demo department, and a few database tests expect a freshly seeded database. CI uses a separate database per job.

## Onboarding a new member
1. An admin adds the member with the **Add a member** wizard (Admin → People → Members → Add a member), giving an email and
   ticking the invitation on its last step, or later clicks **Send sign-in invitation** on the member's page. This queues an
   `invite-member` job and an invitation record; nothing is linked to any account yet.
2. The worker emails the invitee. A **new** email gets Supabase's invitation link; an email that already has an account
   gets a notice to sign in and accept at `/invites`.
3. The invitation link opens `/auth/welcome`. The link delivers one-time tokens in the URL **fragment**, which only the
   browser can read. The app's client uses PKCE, which refuses fragment callbacks, so the page sets the session explicitly
   with `setSession` and removes the tokens from the address bar and history.
4. The invitee chooses a password (at least 12 characters; Supabase enforces the same minimum,
   `minimum_password_length` in `supabase/config.toml`), then accepts the invitation at `/invites`.

Local email (including these links) is in Mailpit at http://127.0.0.1:54324.

## Pay (Phase 1c-1)

Design: master design §7.2–7.3. Plan: `docs/superpowers/plans/2026-11-24-phase-1c-pay-engine.md`.

**What it is:** hours and dollars by pay code for a pay period, calculated from **scheduled shifts, recorded time
entries and approved leave**. It is a calculation until payroll **closes** the period (see *Time and payroll close*).

### Concepts
- **Pay code** — a named kind of pay (Regular, Overtime, Holdover, a leave type…), with a multiplier and an optional
  **export code** for your payroll system. Leave pay codes use the **leave type's key** as their key; a multiplier of 0
  means unpaid. Managed under **Admin → Pay**.
- **Employee group** — members who share one set of pay rules. Members with no group use the group keyed `default`.
- **Hourly rate** — effective-dated per member. Setting a new rate from a date ends the previous one the day before.
  Rates are visible only to department-wide `pay.view` / `pay.manage` holders (not even to the member).
- **Pay rules** — one versioned document per group (`config_versions`, kind `pay.rules`, key = group key): draft →
  approve from a date, like shift patterns and leave policies. Approving needs `pay.manage` and `admin.config.manage`.
  Rules in force on the **first day of the pay period** apply to the whole period.

### How a period is calculated (`computePay` in `@soma/schedule-engine`)
1. Shifts and counted leave are processed in date order within each **work period** (a block of N days aligned to an
   anchor; it can be longer than the pay period).
2. Hours worked above the work period's `threshold` are **federal overtime** at its `multiplier`. A shift that crosses the
   threshold is split exactly (e.g. 20 h regular + 4 h overtime).
3. Each shift type maps to a pay code and multiplier (`assignments`). For an hour that is both contract overtime and
   above the threshold, `overtimeCombination` decides: `highest` (the larger multiplier applies once) or `stack`
   (premiums add: 1.5 + 0.5 = 2.0).
4. Leave counts toward the threshold only if its leave type has *counts as time worked*; it is always paid straight under
   its own code.
5. A callback shorter than `minimumHours` is topped up; the top-up is paid but is not time worked.
6. `compTime`: with `always`, or `member_choice` when the member prefers it, overtime lines earn comp credit
   (hours × `compTime.multiplier`) and **no cash**. A member's preference is the custom field `prefers_comp_time`
   (yes/no) on their member record — create it under **Admin → Custom fields**. Comp credit is shown and exported, and
   is posted to the leave ledger when the period is closed.
7. Each line's dollars are rounded to cents; a member with no rate gets blank amounts, not zero.

```json
{
  "payPeriod": { "kind": "fixed_days", "days": 14, "anchor": "2026-01-01" },
  "workPeriod": { "days": 28, "anchor": "2026-01-01", "threshold": 212, "multiplier": 1.5, "code": "ot" },
  "overtimeCombination": "highest",
  "assignments": {
    "regular":  { "code": "reg",  "multiplier": 1 },
    "overtime": { "code": "ot",   "multiplier": 1.5 },
    "trade":    { "code": "reg",  "multiplier": 1 },
    "holdover": { "code": "hold", "multiplier": 1.5 },
    "callback": { "code": "call", "multiplier": 1.5, "minimumHours": 2 },
    "acting":   { "code": "act",  "multiplier": 1 },
    "training": { "code": "reg",  "multiplier": 1 },
    "detail":   { "code": "reg",  "multiplier": 1, "countsTowardFlsa": false }
  },
  "compTime": { "mode": "never", "multiplier": 1.5, "bankKey": "comp_time" }
}
```
**Every number above is a starter value**, including the 28-day / 212 h work period: verify them against your own work
period election and agreement. Starter rules are created as drafts; nothing is calculated until you approve them.

### Pages
- **Pay → period** (`/pay`, `?start=YYYY-MM-DD`): per-member totals; *Show lines* lists every line with the reason for
  each number. Members without approved rules are reported, never guessed.
- **CSV** (`/pay/export`): one row per member and pay code with export codes and cents, plus a comp-credit row.
  Free text that starts with `=`, `+`, `-` or `@` is prefixed with `'` so spreadsheets do not run it as a formula.
- To see results, a viewer needs department-wide `pay.view` (or `pay.manage`) **and** the ability to read shifts and
  leave (`scheduling.roster.view`, `leave.view`); the Payroll / HR role has all of these.

### Not yet
Whole-timesheet officer sign-off before close, per-payroll-system file formats, salaried members, regular-rate adjustments for non-discretionary pay, and rates or rules that change in the
middle of a pay period (they take effect at the start of the next one).

## Time and payroll close (Phase 1c-2)

Plan: `docs/superpowers/plans/2026-11-24-phase-1c2-time-and-close.md`.

### Recording time (`/time`)
- A **time entry** is hours worked that differ from the schedule (a holdover, a callback, extra hours): member, date,
  hours (0–48), a work type (the same eight as the pay rules) and a reason. It is added to the pay period as extra work,
  so it counts toward the work-period threshold and is paid by the group's `assignments` rule for that type.
- Who may record it is decided **in the database** (`app.can_edit_time`): an officer with `scheduling.roster.edit` whose
  grant covers the member's station (primary assignment, else standing seat) and, if the grant is limited to a shift,
  the member's shift; or department-wide `pay.manage` (payroll). **Nobody records time for themselves.** The page lists
  only the members the caller covers.
- Entries are never edited or deleted. A mistake is **voided** with a reason (who/when/why kept) and recorded again.
- Writes only go through `app.add_time_entry` / `app.void_time_entry`; the table has no direct insert/update/delete.

### Closing a pay period (`/pay`)
- **Close** (department-wide `pay.manage`) recalculates the period, **refuses if any member could not be calculated**
  (for example no approved rules — nothing is guessed), then in one database call stores the frozen result
  (`pay_period_closes.snapshot`), credits comp time to each member's bank (`earn` ledger rows, `run_key comp:<close id>`,
  dated the period's last day) and locks the dates.
- A **closed period is read from its snapshot**: later changes to rates, pay rules or the roster do not change it, and the
  CSV export carries the frozen numbers. Time entries dated in a closed period cannot be added or voided
  (`That pay period is closed`).
- **Reopen** needs a reason (5+ characters). It posts a matching `reversal` for the comp credit (once), unlocks the dates,
  and the page is live again; closing again posts fresh credit. Every close and reopen is audited.
- Closing is exact-period: the close covers the pay period shown (its start is the period start). Overlapping closed
  periods are refused.

### Tests
`pnpm -F @soma/db test` (`pay-close`, `time-entries`), `pnpm -F @soma/web test:db` (loader with entries and snapshots),
`pnpm -F @soma/web e2e e2e/time-close.spec.ts`.

### Not yet
Early-relief (negative) adjustments, whole-timesheet officer sign-off, per-payroll-system formats, mid-period rate or rule
changes.

## Shift trades (Phase 1d-1)

Plan: `docs/superpowers/plans/2026-11-24-phase-1d-trades.md`. Page: `/trades`.

- **Flow:** a member with `scheduling.trade.request` proposes swapping one of their upcoming shifts with another
  member's → the other member accepts or declines → an officer with `scheduling.roster.edit` at **both** stations
  approves or denies (never a party to the trade) → on approval the two shifts change hands in one database step.
- **Rules (all enforced in SQL, `app.request_trade` / `respond_trade` / `cancel_trade` / `decide_trade`):** both shifts must
  be upcoming, scheduled, seated and not Kelly days; an assignment is in at most one open trade; either party can withdraw
  until it is decided; if a shift changes before approval the approval is refused. Writes to `shift_trades` only go through
  these functions.
- **Conflicts:** the swap relies on the roster's overlap constraints, so a trade that would double-book a member or a
  seat is refused and nothing moves. Same-time swaps (trading stations) work because the first shift is freed during
  the swap.
- **Qualification:** the web layer re-checks credentials and rank for each member in the other's seat with the same
  engine as manual fills (`tradeBlocks`). A block can be waived with a reason only by someone holding
  `scheduling.qualification.override` at both stations; the database re-checks that and records the reason on the
  assignments and the trade.
- **Afterwards:** swapped shifts become type `trade` (paid by the pay rules' `trade` mapping) with a line in their
  explain trail; both members are notified at each step.
- **Known limit:** the "Their shift" list shows the next 60 days of other members' shifts, capped at 2000 rows (a 150-member department can exceed that); a picker that filters by member or date is the follow-up.
- **Not yet:** hours-owed/payback trades, one-way give-aways and open vacancy fill with call-back lists (1d-2), leave
  limits per shift or station (1d-3), per-member trade limits.
- **Existing departments:** the new permission is in the starter roles; a department created earlier must add
  `scheduling.trade.request` to its member roles (Admin → Roles).

## Open shifts (Phase 1d-2)

Plan: `docs/superpowers/plans/2026-11-25-phase-1d2-open-shifts.md`. Page: `/open-shifts`.

- **Flow:** an officer with `scheduling.roster.edit` at a seat's unit posts an unfilled seat and time (regular or overtime, with a
  reason, at most 48 h, in the future) → members with `scheduling.openshift.claim` claim it → an officer at that unit approves one
  claim → the assignment is created and the other pending claims are superseded (everyone is notified).
- **Rules (SQL: `post_open_shift`, `cancel_open_shift`, `claim_open_shift`, `withdraw_claim`, `decide_claim`):** the seat must not already be
  filled or posted for that time; a claim is refused if it overlaps the member's own scheduled shift; one pending claim per member per
  open shift; nobody decides their own claim; cancelling withdraws pending claims. Tables have no direct writes.
- **Conflicts on approval:** the assignment is inserted inside `decide_claim`, so the roster's overlap constraints refuse a double-booked
  member or an already-filled seat, and nothing changes.
- **Qualification:** the web layer checks the claimant against the seat with the same engine as manual fills and trades
  (`claimQualification`); a block needs an override reason from someone holding `scheduling.qualification.override` at the unit,
  which the database re-checks. Acting (below minimum rank where allowed) is recorded on the assignment.
- **Visibility:** open shifts are visible to claim-permission holders and to officers of the seat's unit; claims to the claimant and those officers.
- **Not yet:** call-back lists and mandatory hold-over ordering, special pay rules for open shifts, leave limits (1d-3).
- **Existing departments:** add `scheduling.openshift.claim` to their member roles (Admin → Roles).

## Minimum staffing and the mandate list (Phase 1d-4)

Plan: `docs/superpowers/plans/2026-11-27-phase-1d4-staffing-mandate.md` (owner questions listed there). Pages: `/roster`
(staffing banner), `/mandate`, **Admin → Scheduling → Staffing rules**.

- **Staffing rules are configuration** (`config_versions`, kind `staffing.rules`, key `default`), versioned and approved
  like shift patterns. A *group* is a set of credential type keys (e.g. ALS = `paramedic` or `aemt`); the rules set a
  department minimum per group and a per-unit minimum for every org unit of a given type. The career template seeds a
  **draft** (25 ALS, 2 ALS per `unit`); nothing is checked until it is approved (`admin.config.manage`).
- **Evaluation** (`evaluateStaffing` in `@soma/schedule-engine`, loaded by `server/scheduling/staffing.ts`) is minute
  by minute over the operational day (24 h from the pattern's shift start): every seated, scheduled shift overlapping it
  counts while it is on, so split seats and a late relief are handled, and a dip of any length is a violation with its
  times listed. A member counts for a group when a credential of the group is valid through the end of that shift. The roster shows department counts, flags each unit below its minimum and,
  when the department minimum is met, suggests **temporary transfers** (`suggestTransfers`: never takes a donor below
  the minimum at any moment, prefers non-officer seats). TTs are suggestions; the officer cancels and fills.
- **Mandate lists** (`mandate_lists`, `mandate_list_entries`, append-only `mandate_events`): written only through
  `app.create_mandate_list`, `mandate_add` (bottom), `mandate_remove`, `mandate_reorder` (exactly the active members),
  `mandate_set_exempt` (null reason clears), `mandate_skip` (one date, position kept) and `mandate_record`. All need
  department-wide `scheduling.mandate.manage`; every change except adding needs a reason and is logged and audited.
  `mandate_record` also needs roster edit at the seat's unit, creates an `overtime` assignment (the roster's overlap
  constraints refuse a double-booking), moves the member to the bottom and notifies them. Anyone with roster view
  can read the lists and history.
- **Next up** (`mandateCandidates`): the list in order, passing over members who are exempt, already scheduled that
  day, on pending or approved leave, skipped for the date, separated or not in the group. The page suggests one member
  per hole below the department minimum.
- **Reordering** is drag and drop with Move up / Move down buttons for keyboard and screen-reader users.
- **Not yet:** applying a TT in one step, out-of-class lists, mandate
  ordering rules from SOG 130 (see the plan's owner questions).
- **Existing departments:** add `scheduling.mandate.manage` to the officer roles that mandate (Admin → Roles) and create
  staffing rules under Admin → Scheduling → Staffing rules.

## Assets, checklists and inventory (Phase 3a)

Plan: `docs/superpowers/plans/2026-11-25-phase-3a-assets-inventory.md`. Module key `inventory` (Admin → Settings). Pages:
`/assets`, `/checks`, `/inventory`; admin: Asset types, Checklists, Items and locations, and Custom fields → Asset fields.

### Who can do what
- **Reads are department-wide** for holders of `inventory.asset.view` / `inventory.stock.view` (every station's assets and
  stock are visible); **writes are scoped to the location's org unit** and checked in SQL. A stock location with no station
  inherits its nearest ancestor's; with none, department-wide permission is needed. Moving an asset needs the permission at
  both stations. Members choose their station from the full list when recording a check or stock movement.
- Permissions: `inventory.asset.{view,manage,event}`, `inventory.check.{perform,manage}`, `inventory.stock.{view,use,manage}`.
  Members get view/perform/use; officers add `asset.event`; Logistics and Fleet roles manage; the Auditor reads.
- Existing departments created before this need these permissions added to their roles and the module turned on.

### Data model and rules
- **Assets:** typed (`asset_types`, archived never deleted), status `in_service | out_of_service | reserve | maintenance | retired`,
  location = an org unit, custom fields from the `asset` registry (validated: known, unarchived, required present).
  `assets.status` and location change only inside `app.record_asset_event`, which writes the `asset_events` row in the
  same transaction. `out_of_service` and `retired` need a reason; `retired` is terminal (notes only) and must precede archiving.
  **A failed check never changes status**: people set the truck in or out of service.
- **Checklists:** versioned JSON items (`pass_fail | number | text`, required or optional). Every save is a new version and
  the old one stops accepting completions; a completion stores a snapshot of the version it answered, so history never
  changes. Completions are by the caller's own member, append-only, and log one `check` event on the asset.
  Starter: **Daily Truck Check** (generic) and **Drug Inventory** — a seal/count verification checklist only; chain of custody,
  witnessed waste and discrepancies for controlled substances are Phase 3b.
- **Inventory:** items, a tree of stock locations (`storeroom, station, apparatus, compartment, container`), par levels, and
  an append-only `stock_ledger` of signed deltas (`receive, use, adjust, transfer_out, transfer_in`). On-hand is the view
  `stock_levels` (no cached balance); `low_stock` lists pairs below par (`critical` at or below the minimum). Stock can never
  go below zero (refused, not clamped); adjustments need a reason; transfers write two rows with one `transfer_id` and take
  advisory locks so two racing transfers of the last units cannot both succeed.
- `asset_events`, `checklist_completions` and `stock_ledger` raise on update, delete and truncate (`app.forbid_mutation`),
  even for the table owner. Fix mistakes with a compensating entry.
- **Starter pack** (editable, applied with the department template): asset types Apparatus, Cardiac monitor, Cot, Ballistic
  vest, Turnout gear, Equipment; asset fields serial number, size, issue and expiration dates, assigned to; two checklists;
  a few supplies and a Main storeroom. All values are examples.
- **3b hooks (not built):** ledger rows carry `witnessed_by`, `lot_id`, `signature_id` and `reference`; `items.is_controlled`
  exists but a check pins it false; `stock_locations.kind` reserves `container`; checklist completions can reference a stock
  location. Controlled substances will get their own ledger rather than relaxing these rules.

### Tests
`pnpm -F @soma/db test` (`assets`, `checklists`, `inventory` incl. a two-connection race), `pnpm -F @soma/web test:db`
(`inventory-servers`), `pnpm -F @soma/web e2e e2e/inventory.spec.ts`.

### Not yet
Lots and expiry, purchasing, barcode scanning, photos on checks, work orders and maintenance schedules, auto out-of-service
from failed checks, per-member issued gear, mobile/offline entry.

## Leave limits (Phase 1d-3)

Plan: `docs/superpowers/plans/2026-11-25-phase-1d3-leave-limits.md`. Admin: **Admin → Leave → Leave limits**.

- **What it is:** a cap on how many members may be on **approved** leave on the same day, for the whole department or a
  station subtree (`org_unit`, includes sub-units), optionally for one shift and/or one leave type, from a start date.
  A limit of `0` means no one may be off. Archive a limit to lift it.
- **Members can always request.** The limit is enforced when an approver **approves**: `app.decide_leave` refuses with
  `Leave limit: "<label>" allows at most N member(s) on leave on <date> (M already approved)` when any day of the request
  would exceed it. Exactly at the limit is allowed; one over is refused.
- **Counting:** a member counts for a day when an approved request covers that date (pending, denied and cancelled do not).
  A member's scope is where they work now (primary assignment, else standing seat), the same rule as leave approval; a
  leave-type limit only counts, and only applies to, that type. The request's own member is never counted against themselves.
- **Override:** a department-wide `leave.manage` holder can approve anyway by giving a reason (5+ characters); the database
  re-checks the permission and records `Limit override: <reason>` in the request's decision note. Plain approvers cannot waive.
- **Approvals screen:** each pending request shows the days where approving would reach or exceed a limit
  (`app.leave_request_limits`); the override field appears only for managers on a request that is over.
- **Not yet:** seniority-based auto-approval, waitlists, per-leave-type fairness, limits driven by actual roster staffing.
- `app.decide_leave` now takes an optional 4th argument (override reason); the 3-argument call still works.

## Guided rule builder (Phase 1e)

Plan: `docs/superpowers/plans/2026-11-25-phase-1e-rule-builder.md`. Pages: **Admin → Pay**, **Admin → Leave**, **Admin → Shift patterns**.

Pay rules, leave accrual policies and shift patterns are still plain versioned JSON in `config_versions` (draft → approve from a
date). Nothing about storage changed; the builder is a way to edit, understand, test and compare those documents.

- **Guided form** (`apps/web/src/components/rule-builder/`): `RuleForm` renders one section per `SectionSpec` in `specs.ts` (label, plain-English
  help, unit, advice). Validation is the zod schema in `@soma/validators` (`issuesToFieldErrors` turns issues into per-field plain-English
  messages). **Advanced JSON** is the same document in a textarea; switching views loses nothing. Settings the schema does not know
  are kept as written and reported ("not used by the rules"). Patterns keep their existing guided form (cycle toggles, offsets, Kelly).
- **What this means**: `describePayRules`, `describeAccrualPolicy`, `describePattern` (`@soma/schedule-engine`, pure, golden-tested) give
  one sentence per rule and update as you type.
- **Simulate** runs the **saved draft** next to the **approved** rules through the real engines and shows both side by side. It writes nothing
  (a test counts rows before and after) and needs the same permission as seeing the real result (pay: `pay.view`/`pay.manage`; accrual:
  `leave.manage`; patterns: `scheduling.config.manage`).
  - *Pay*: real members for a pay period (`calculatePayPeriod` with a `rulesOverride`), or made-up sample shifts (`samplePay`).
    A pay period uses the rules in force on its first day. A closed period shows a fresh calculation, not its frozen snapshot.
  - *Accrual*: the next 12 periods for a real member (hire date and current balance) or sample facts (`projectAccrual`), with cap and carryover.
  - *Pattern*: day-by-day on-duty comparison for one shift (`comparePatterns`) plus how many generated shifts approving would withdraw.
- **Compare versions** shows any two versions setting by setting (`diffConfig`) and what changed in plain English. Read-only.
- **Approve guard (server-enforced)**: approving re-loads the draft and checks its schema and **references** (pay codes exist and are not
  archived, comp-time bank exists, every pattern platoon is a department shift with an offset), then verifies a **simulation token**
  (`apps/web/src/server/rules/sim-token.ts`): an HMAC over tenant, kind, key, version, a hash of the exact draft, and the user, valid 30 minutes.
  Saving the draft changes its hash, so a token dies when the draft is edited. The approval's audit reason records what was simulated and
  the token's check code. The Approve button is disabled until a fresh token exists, but the server refuses without it (tested with a
  forced click, a forged token, another user's token and an edited draft).
  - **Secret**: `SOMA_SIM_TOKEN_SECRET` if set (16+ characters), otherwise derived from `SOMA_DB_URL` (server-only; it carries the database
    password). With neither, signing throws and verifying refuses (fails closed). Set the variable explicitly in production.
  - `SIMULATION_REQUIRED` in `apps/web/src/server/rules/guard.ts` is the single switch to relax the requirement later.
- **Adding a field**: add it to the schema, then to a section in `specs.ts`; `apps/web/tests/rule-specs.test.ts` fails until every schema
  setting has a spec and every spec points at a real setting.

### Defaults applied (the plan's recommendations; change any of them in review)
1. Simulation is required before approving all three kinds (no tenant switch yet). 2. For pay, any real period or the sample mode counts.
3. No durable simulation record in v1 (the audit reason names it). 4. No new permission: whoever can see the real result can simulate.
5. Unknown keys in hand-edited JSON are kept and reported; the schema still rejects invalid documents. 6. Sample inputs: a real member and
period, plus one sample mode per kind; no payroll import. 7. A second person approving (drafter cannot approve their own draft) is not in 1e.

### Not yet
New rule kinds, drag-and-drop programming, importing rules from other systems, simulating rate changes or leave limits, multi-step
approval chains, scheduled "approve on date", simulation history.

## Documents, SOGs and forms (Phase 4a)

Plan: `docs/superpowers/plans/2026-11-25-phase-4a-documents-forms.md`. Pages: `/documents`, `/sogs`, `/forms`, `/admin/form-definitions`.
Modules `documents` and `forms` (Admin → Settings turns them on for departments created before this).

### Documents
- **Folders** nest; a folder can be restricted to department-wide holders of a permission (the starter **HR** folder uses
  `admin.members.manage`). A restricted folder hides everything under it from everyone else, including the file itself
  (`attachments` rows of entity `document_version` follow the version row's visibility, not just `files.view`).
- A **document** has a kind (document / SOG / policy), an optional number (SOG 3.4) and many **versions**. Upload creates a
  *draft*; `documents.publish` publishes it, which **supersedes** the previous version in one transaction (it stays
  readable). A published version's file, label, dates and notes can never change, and versions are never deleted.
  Backdating an effective date needs `documents.backdate` and a reason. Concurrent publishes are serialised per document.
- Writes only go through `app.save_folder`, `create_document`, `add_document_version`, `publish_document_version`, `archive_document`.

### Required reading (SOGs)
- `sog.assign` assigns a *published* version to everyone, to units (and their sub-units) and/or roles, with a due date
  (default 14 days), a statement and an optional typed-name requirement. Assignees are the active members matching the
  audience at that time; the daily job (`reading-reminders`, `app.send_reading_reminders()`) adds later joiners.
- A member acknowledges once (`app.acknowledge_reading`): the row records member, version in force, server time, the
  exact statement and method (click or typed name) plus a SHA-256 `ack_hash`, and **cannot be changed or deleted**.
  Acknowledging for someone else, an unassigned reading, a closed reading or after a newer *major* version is refused.
- **Major vs minor** is the publisher's choice at publish time: a major version closes the old reading and opens a new one
  for the same audience (old acknowledgements remain as history); a minor one keeps the open reading.
- **Reminders** go through the notifications + jobs outbox at assignment, 7 days before due, on the due date, then every 7
  days while overdue; each is logged per (reading, member, kind, day) so a rerun never double-sends. Acknowledged and
  separated members get none; email honours notification preferences.
- Officers with `sog.report` see who has not read it for their unit; members see only their own rows.

### Forms
- A **definition** is versioned JSON: fields use the custom-field types (`text, long_text, number, integer, boolean, date,
  select, multi_select, email, phone`) plus an optional `show_if {field, equals}` on an *earlier* field. It also says
  whether a signature is required (with the statement the signer agrees to) and whether an officer approves. Definitions are
  never edited: **saving creates a new draft version**, publishing retires the old one.
- **Submissions** are append-only and keep a copy of the definition they answered, so editing the form later never changes
  history. The database validates answers (required, type, options, hidden fields must be empty) with the same wording as
  custom fields (`app.validate_form_answers`).
- **Signatures:** typed (the member retypes their own full name) or drawn (PNG stored base64 in the signature row, so
  members need no file permissions). Each records signer, server time, method, the exact statement, IP and browser.
- **Hashes** are computed in SQL in the function that inserts the row:
  `submission_hash = sha256(tenant | definition_id | definition_version | member_id | submitted_at(UTC ISO) | answers jsonb text)`;
  `signature_hash = sha256(submission_hash | signer | signed_at | method | statement | sha256(image))`.
  `app.verify_submission(id)` recomputes both from stored data; the submission page shows *Intact* or a warning. This shows the
  stored record was not altered after submission; it does not make an exported file tamper-evident (see below).
- **Approval:** `approval = officer` needs a `forms.approve` holder whose grant covers the **submitter's station**, never the
  submitter. Decisions (`approved`, `rejected`, `returned` with a note) are append-only rows; status is a view. A returned or
  rejected submission is corrected by a **new submission that links to the original**, which stays visible, marked
  "corrected by". The submitter can void before any decision; `forms.manage` can void any (reason required).
- Starter content (editable, no legal review): folders *Policies and SOGs, Forms Library, Training, HR* and three forms
  (Incident / Injury Report, Vehicle Damage Report — officer approval and signature; Equipment Issue Receipt — signature only).

### Defaults applied for the plan's open questions
Click acknowledgement (typed name per reading); publisher chooses major/minor; HR folder restricted by permission; 14-day
due date with the reminder schedule above; officer sign-off on incident and vehicle reports only; on-screen signatures for
internal forms with legal-grade sealing later; corrected submissions never replace the original; no NinthBrain import (upload
current PDFs as version 1 and rebuild forms in the builder).

### Not yet (needs a later compliance pass)
PDF/A rendering of submissions, platform sealing (PAdES with a KMS key and an RFC 3161 timestamp), step-up authentication at
signing, consumer e-sign consent screens and public signing links, per-form signature policy (witness, countersign order),
retention schedules and legal holds, repeating sections/photo/GPS fields, multi-step approval chains, review-cycle reminders
for documents, redlines between versions, full-text search, offline form sync.
Existing departments: add the new permissions to their roles (Admin → Roles) and enable the modules.
Tests: `packages/db/tests/{documents,readings,forms}.test.ts`, `apps/web/tests/db/documents-forms.test.ts`,
`apps/worker/tests/db/reading-reminders.test.ts`, `apps/web/e2e/{documents,forms}.spec.ts`.

## Controlled substances: custody (Phase 3b)

Plan: `docs/superpowers/plans/2026-11-25-phase-3b-controlled-substances.md`. Module key `custody`, pages under `/custody`, admin at
`/admin/custody`. Migrations `20261124000031` (catalog, locations, lots, seals), `…32` (ledger, witness requests, movements),
`…33` (counts, discrepancies, expiry and recall views).

> **TEST MODE UNTIL REVIEWED.** SomaOS records custody and surfaces problems. It does not decide what the law requires. Do not use it
> as the system of record for controlled substances in a real department until counsel and the medical director have worked through
> the Compliance Boundary checklist below. Every custody page says so.

### What it is
- **Catalog:** `cs_items` (medication, schedule label, unit), `cs_lots` (lot number, expiry, recall), `cs_locations` (vault, station,
  unit, drug box, member; each belongs to an org unit). Separate from the 3a stock tables.
- **Ledger:** `cs_ledger` is append-only (update, delete and truncate are rejected, even for the table owner). Every row is
  attributed to the member who did it (stamped in SQL, never a parameter) and signed: `delta` is positive for receive and transfer in,
  negative for administer, waste and transfer out. A movement can never take a lot below zero at a location (refused, not clamped);
  expired or recalled lots cannot be received, moved or administered (waste, return and adjust stay possible). Mistakes are corrected only
  by a **witnessed adjust**.
- **Hash chain:** each location has its own chain. A new row's hash covers the previous hash and every field that matters; writers to a
  location are serialized by locking its row. `app.verify_cs_chain(location)` (audit or manage) reports the first entry that does not
  verify; the location page shows the result and a count opens a `chain` discrepancy if it fails. A hash chain shows tampering; it does
  not stop someone with database-owner rights (anchoring the chain heads outside the database is future work).
- **Balances** are views over the ledger (`cs_balances`), never a stored number. `cs_expiring` (90 days) and `cs_recalled` are views too.

### Who can do what (four separate permissions; none implies another)
| Permission | Can |
|---|---|
| `custody.record` | At their unit: receive, administer, transfer, return, request waste, seal, count |
| `custody.witness` | Confirm witness requests at their unit (never their own) |
| `custody.audit` | Read everything, department-wide; run the chain check; cannot write |
| `custody.manage` | Catalog, lots, locations, recalls, adjustments, discrepancies (investigate, escalate, resolve) |

The starter roles: **Department Admin holds none by default**; Member, Company Officer and Shift Commander get record and witness;
the new **Controlled-Substance Officer** and the Medical Director get audit and manage; the Read-only Auditor gets audit.
Existing departments must add these permissions to their roles and turn the module on (Admin → Settings).

### Witnessing
A witness is always a **different, authenticated member** confirming from their own session. The performer requests a witness
(`request_cs_witness`); the named witness confirms or declines (`confirm_cs_witness`); the performer then completes the action and the
stored request is **consumed once**, only for exactly the details the witness saw (quantities compare equal however they were typed).
Requests expire after 30 minutes. Waste and adjust always need one; moving stock into or out of a drug box or a member needs one;
seal breaks and counts need one. The UI is `/custody/witness`.

### Counts and discrepancies
The Drug Inventory count is **blind and binding**: the sheet lists the lots held with names only, the counter enters what they see, a
witness confirms, and the expected quantity is read in SQL when the count is submitted. Every lot held must be counted. Any difference
(quantity, seal number, or a failing chain) opens a **discrepancy**: it is never deleted or edited, only its status moves
(open → investigating → escalated → resolved) by appending events. The counter and the witness cannot resolve their own count; a
resolution may post one witnessed `adjust` linked to the discrepancy. "Escalate" records a free-text report reference; nothing is filed
anywhere.

### Defaults applied (the plan's recommended answers to the open questions)
1. Witness confirms from their **own session**; same-device step-up waits for the auth design.
2. Administer needs **no witness**, only a free-text incident/run number (incident numbers only, no patient identifiers).
3. **Every waste** is witnessed by a different member with `custody.witness`.
4. Counts are **blind and two-person** at shift change; frequency is the department's and is not enforced.
5. **Any** difference opens a discrepancy; no automatic location hold; escalation is free text.
6. Discrepancies are resolved by a Controlled-Substance Officer or Medical Director (`custody.manage`), never the counter or witness.
7. `reference` holds an incident number only; no PHI.
8. Ledger rows are **never purged**; counsel confirms the minimum retention.
9. Per-unit scope for record, witness and manage; department-wide for audit.
10. Release is gated on the checklist below; run in test mode until then.

### Compliance Boundary: pre-release checklist for counsel and the medical director
Nothing here is a legal conclusion. Each row is a question to confirm before a real department relies on the module.

| Topic | Source (per research A3) | In this phase | Confirm |
|---|---|---|---|
| Records of receipts and deliveries, retention (reported as 2 years; 21 CFR 1304.04 / 1304.27) | Reported DEA | Ledger rows are kept indefinitely; no purge function exists | Retention period; required data elements; whether the fields satisfy 1304.27 |
| Secure storage in a locked cabinet or vehicle (21 CFR 1301.80) | Reported DEA | Seal tracking is a record only, not a control | Whether seal events are expected as records |
| Theft or significant loss reporting (one business day; Form 106) | Reported DEA | `escalated` status and a free-text report reference; no timers, nothing filed | What counts as significant; who decides; timers |
| Waste of a partial dose: witness (research sources conflict) | Conflicting | Witness required for every waste (stricter, policy) | Whether required, and by whom, in our state |
| Shift-change counts and frequency | Department or state policy | Binding blind count; frequency not enforced | Required frequency and who may count |
| Discrepancy tolerance, officer approval, location hold | Department policy | Any difference opens a discrepancy; an officer resolves it | Zero tolerance for every schedule? |
| Hash chain and separation of permissions | Engineering choice | Built | Whether it conflicts with record-keeping expectations |
| Administer needs a witness or a standing/verbal order reference | Unclear, policy | Not required; free-text reference | Whether orders must be linked |
| State-specific rules (licensing, seal logs, count frequency) | State law | Not configurable | Per-state list |

Hooks left for later: ePCR linkage (the `reference` field), notice timers on `escalated`, DEA registrations and designated locations,
Form 41 destruction and biennial inventory, ordering (Form 222 / CSOS), state rule configuration, external anchoring of chain heads,
step-up PIN or biometric witnessing, barcode and smart-safe ingest.

Tests: `packages/db/tests/{cs-catalog,cs-ledger,cs-counts}.test.ts` (including the tamper test and the concurrent last-units race),
`packages/validators/tests/custody.test.ts`, `apps/web/tests/db/custody.test.ts`, `apps/web/e2e/custody.spec.ts`.


## Training (Phase 4b)

Plan: `docs/superpowers/plans/2026-11-25-phase-4b-training.md`. Pages: `/training`, `/training/[sessionId]`, `/training/compliance`, `/admin/training`.
Replaces NinthBrain's training scheduling. Module key `training`; turn it on in Admin → Settings.

### Data model
- **Catalog (department-wide config, archive never delete):** `training_categories` (free-text `external_code`), `training_courses` (default hours, optional credential type granted on completion, `completion_rule.minHoursPct`), `training_requirements` (hours per category for a rank and/or role, a window, an effective date range; one open requirement per category+rank+role is enforced by an exclusion constraint). Written only by `app.save_training_*` / `archive_training_*` (department-wide `training.course.manage`).
- **Sessions:** `training_sessions` (draft → scheduled → completed / cancelled), `training_audience_rules` (rank, role, shift, org unit, member), `training_enrollments` (`required`, `signed_up`, `added`; `enrolled`, `waitlisted`, `withdrawn`).
- **Attendance** is **insert-only** (`training_attendance`; a trigger rejects update, delete and truncate even for the table owner). A correction is a new row with `supersedes_id`; the newest row per enrollment wins (`training_attendance_current`). **Hours are the view `training_hours`**, never a cached total, and a cancelled session's hours disappear from it.
- **Awards** (`training_awards`, insert-only, unique per session and member) record each credential granted or renewed.

### Who can do what (checked in SQL, not only in the web layer)
| Action | Needs |
|---|---|
| Create, publish, reschedule, cancel a session; add attendees; complete | `training.session.manage` at the session's unit (department-wide for department-wide sessions) |
| Mark attendance | `training.attendance.mark` or `.manage` at the unit, or being the session's instructor. **Nobody marks their own** unless they hold department-wide `training.attendance.manage` |
| Correct attendance after the correction window (30 days after the session ends, `app.training_correction_days()`) | department-wide `training.attendance.manage` |
| Award credentials on completion | `credentials.manage` (department-wide) as well |
| Put enrolled members on the roster | department-wide `scheduling.roster.edit` as well |
| Sign up / withdraw | any holder of `training.session.view` |
| See compliance | `training.compliance.view`: yourself always, your unit's members, or everyone for a department-wide grant |

Published sessions are visible to every `training.session.view` holder; **drafts only to managers at the unit and the instructor** (members hold a department-wide view grant, so "view" must not reveal drafts).

### Attendance, completion and credentials
- `attended` defaults to the full session length; `partial` needs hours and a note (5+ characters); `absent` and `excused` are 0 hours. Hours can never exceed the session length. Only `enrolled` members can be marked, after the session has started.
- **Complete** marks the session done and, for each attendee with at least `minHoursPct` of the session's hours, **inserts a new `member_credentials` row** and an award. The web layer computes issue and expiry dates with the same `credentialExpiry` rule as the credentials pages and shows a preview first. A renewal never edits or shortens an existing credential. Completing again awards nothing twice. Attendance changed after an award is flagged on the session page and never revokes the credential automatically.

### Waitlist
`sign_up_training` locks the session row, enrols up to `capacity` and waitlists the rest in order (`queued_at` uses `clock_timestamp()` so same-moment sign-ups keep their order). Withdrawing promotes the first waitlisted member and notifies them. Required members always count toward capacity.

### Compliance
`windowFor` and `trainingCompliance` in `packages/schedule-engine/src/training.ts` are one pure rule used by both the compliance page and the reminder job. Windows: `calendar_year`, `rolling_months`, `fixed_cycle` (cycles end on month/day every N years, counted from the requirement's effective date; Feb 29 falls back to Feb 28). Status: `met`, `on_track`, `due_soon` (within 30 days of the window end), `overdue`. A window that just ended short stays `overdue` for a 30-day grace, then the new window takes over and earlier hours do not carry forward. A rolling window has no end, so a shortfall is overdue immediately. Hours outside the window, in another category, or from cancelled sessions do not count.
The page lists only members the caller may see (`app.training_compliance_members`, `app.training_compliance_hours`) and exports the rows on screen as CSV (free text that starts with `=`, `+`, `-` or `@` is defused).

### Reminders (worker `training-reminders`, daily)
Per department with the module on: requirement reminders at `due_soon` and `overdue` (one per member, requirement, window and level, logged in `training_reminder_log` so a rerun sends nothing), a daily digest to each officer holding `training.compliance.view` listing overdue members in their scope, and a reminder to enrolled members of any session starting within 24 hours.

### Roster link
`app.schedule_training_assignments` inserts seatless `training` assignments for enrolled members and relies on the roster's own overlap rule: a member already working is **skipped with a reason**, never overridden (kelly days do not block, matching the roster). Cancelling the session, or a member withdrawing, cancels only those linked rows. Note: nothing in the database stops roster assignments in a closed pay period, so the roster link does not check payroll locks.

### Starter data (examples to edit)
Seven categories, six example courses (CPR renewal grants the CPR credential) and two **example requirements that start next January 1**, so an unedited example can never produce an overdue notice. No hour figure is a verified ISO, state or NCCP requirement; category codes are free text.

### Defaults applied from the plan's open questions
1. **NinthBrain import is not built.** It needs a sample export from the department (fields, category names, how credentials are recorded). Recommended: one-time CSV of completed records and current credentials through a preview-and-map screen; no live sync.
2. Hour categories: neutral starter set with free-text external codes.
3. Attendance: assigned instructor and officers with scope; nobody marks themselves except a department-wide training manager.
4. Credential awarded when an officer clicks complete, after a preview; later edits flag but never revoke.
5. Self sign-up for every published class (waitlist past capacity) except "by assignment only"; withdrawal until the start.
6. Roster assignments are optional per session and never override.
7. Correction window 30 days; department-wide managers can correct older rows.
8. Reminder cadence as above (the plan's "30 days before the window ends" is the `due_soon` threshold).
9. No proration for volunteers or part-time; use a smaller hour value on a volunteer role's requirement.

### Existing departments
Add the `training.*` permissions to your roles (Admin → Roles) and turn the module on. Starter roles already carry them: members get catalog and session view, unit officers run sessions and see their unit's compliance, Training Officer manages everything.

### Not built
NinthBrain importer, competency programs and task books, instructor qualification checks, quizzes and LMS content, external CE sync (CAPCE, NREMT), QR or offline attendance, recurring series, room and equipment booking, cost tracking, an edit form for an existing course or session (archive and recreate, or reschedule a session).

### Tests
`packages/db/tests/training-{catalog,sessions,roster}.test.ts`, `packages/schedule-engine/tests/training.test.ts`, `packages/validators/tests/training.test.ts`, `apps/worker/tests/db/training-reminders.test.ts`, `apps/web/tests/db/training.test.ts`, `apps/web/e2e/training.spec.ts`.

## Wizards and admin navigation

Plan: `docs/superpowers/plans/2026-11-28-admin-wizards-foundation.md`. Pages: `/admin` (setup overview), `/admin/setup`
(department setup), `/admin/members/new` (add a member).

Admin pages are grouped in a sidebar (Department, People, Scheduling, Time, pay and leave, Training, Documents and forms,
Inventory and assets, Controlled substances, Compliance). `/admin` shows every group as a card with each page's setup
status and a **Continue setup** link. Configuration is guided: a wizard walks one section at a time, validates each step,
shows a review and saves through the same server actions as the plain pages. Progress is saved after every step
(`setup_progress`), so people can stop and resume.

### Pieces
| What | Where |
|---|---|
| Nav registry (groups, items) | `apps/web/src/lib/admin-registry.ts` (`ADMIN_GROUPS`, `ADMIN_ITEMS`, `visibleAdminSections`) |
| Sidebar | `apps/web/src/components/admin-nav.tsx`; server wrapper `visibleAdminSectionsFor(ctx)` in `src/server/nav.ts` |
| Setup status probes | `apps/web/src/server/setup-status.ts` (`SETUP_PROBES`, keyed by href) |
| Wizard framework | `apps/web/src/components/wizard/` (`Wizard`, `WizardDefinition`, `WizardStep`, `StepProps`, fields, `toFormData`) |
| Wizard registry (permission, page, progress scope) | `apps/web/src/components/wizard/registry.ts` (`WIZARDS`) |
| Progress server actions | `apps/web/src/app/(app)/admin/wizard-actions.ts`; loader `loadWizardProgress` in `src/server/wizard-progress.ts` |
| Progress table and functions | `supabase/migrations/20261128000100_setup_progress.sql` |
| Step schemas | `packages/validators/src/wizards.ts` |
| Reference wizards | `admin/members/new/add-member-wizard.tsx`, `admin/setup/department-setup-wizard.tsx` |

### Recipe: add an admin page to the navigation
1. Build the page under `apps/web/src/app/(app)/admin/<path>/page.tsx` with its own permission check (the nav only hides
   links; the page and the database still enforce).
2. Append one line at the end of its group's block in `ADMIN_ITEMS`:
   ```ts
   { group: 'time-pay-leave', href: '/admin/holidays', label: 'Holidays', description: 'Paid holidays and how they are paid.',
     anyOf: ['pay.manage'], module: 'pay' },
   ```
   Add `wizard: '<key>'` when the page has a guided flow, `term: 'shifts'` to follow the department's own word.
   A new group goes in `AdminGroupKey` and `ADMIN_GROUPS` (display order).
3. Optional: a setup-status probe in `SETUP_PROBES`, keyed by the same href, returning `'done'` once something is
   configured (`exists(...)`) or `config(tx, '<kind>')` for versioned config (draft = in progress, approved = done).
4. `pnpm -F @soma/web test` (`tests/admin-registry.test.ts`) fails on a duplicate href, an unknown permission or wizard,
   a missing `page.tsx`, or an admin page directory that is not in the registry.
5. E2E: groups start collapsed except the current page's group. Open a page with
   `openAdminNavItem(page, 'Time, pay and leave', 'Holidays')` from `e2e/helpers.ts`, or `page.goto` it.

### Recipe: add a wizard
1. **Register it** in `WIZARDS` (`components/wizard/registry.ts`):
   ```ts
   'holiday-setup': { title: 'Holiday setup', href: '/admin/holidays/setup', permission: 'pay.manage', progress: 'department' },
   ```
   `progress: 'personal'` gives each user their own draft (use it for "add one X" wizards).
2. **Step schemas** in `packages/validators/src/wizards.ts` (or the feature's validator file), with a test. Each validates
   one step's values as the browser holds them (strings; `""` means none). Keep your own messages ("Required",
   "Use YYYY-MM-DD"); zod's developer wording is rewritten for people.
3. **Definition** in a client module next to the page (`'use client'`), as a module-level constant:
   ```tsx
   'use client';
   import { holidayBasicsSchema } from '@soma/validators';
   import { IDLE, Wizard, WizardText, toFormData, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
   import { saveHoliday } from '../actions'; // an EXISTING (prev, FormData) server action

   export type HolidayContext = { payCodes: { value: string; label: string }[] };

   function Basics(p: StepProps<HolidayContext>) {
     return <WizardText step={p} name="label" label="Holiday name" required hint="As it appears on timesheets." />;
   }

   export const holidayWizard: WizardDefinition<HolidayContext> = {
     key: 'holiday-setup',
     title: 'Holiday setup',
     steps: [
       {
         key: 'basics', title: 'The holiday', description: 'Name and date.', help: 'Longer help text.',
         schema: holidayBasicsSchema,
         defaults: () => ({ label: '' }),
         skipIf: (_data, ctx) => ctx.payCodes.length === 0, // optional
         Component: Basics,
         summary: (v) => [{ label: 'Name', value: String(v.label ?? '') }],
       },
     ],
     review: { title: 'Review and save', description: 'What will be saved.', submitLabel: 'Save holiday' },
     commit: (data) => saveHoliday(IDLE, toFormData({ label: data.basics?.label })),
   };

   export function HolidayWizard({ context, saved }: { context: HolidayContext; saved: SavedProgress }) {
     return <Wizard definition={holidayWizard} context={context} saved={saved} exitHref="/admin/holidays" />;
   }
   ```
4. **Page** (server component): check the permission, load the options the steps need into a serialisable `context`,
   load saved progress, render the wizard:
   ```tsx
   const saved = await loadWizardProgress(ctx, 'holiday-setup');
   return <HolidayWizard context={context} saved={saved} />;
   ```
5. **Writes** go only through existing server actions or SQL functions (RLS applies). Pick one style per step:
   - *Collect, review, commit*: steps only collect; `commit` calls one server action. For several related rows, write
     one action that does it in **one transaction** reusing shared helpers (see `addMemberFromWizard` and
     `src/server/members.ts`). Return `fieldErrors` keyed `"<step>.<field>"` and the wizard sends the user back to that
     step with the error shown.
   - *Save as you go*: a step's `save(values, data, ctx)` runs after it validates (e.g. `saveSettings` in department
     setup); a failed result keeps the user on the step.
   - *Embed an existing form*: set `form: false` and render the page's existing `ActionForm` component in the step
     (department setup's `AddUnitForm`, `SeatForm`, ...). The page re-renders after each save, so lists in `context`
     update.
6. **Link it**: set `wizard: '<key>'` on the registry item, and link to the wizard page from the plain page
   (e.g. **Add a member** on `/admin/members`).
7. **Tests**: schema tests in `packages/validators/tests`; e2e that walks the wizard and asserts on the resulting list
   (the wizard is replaced by its done screen after success). Discard leftover drafts in `beforeAll`:
   `update setup_progress set discarded_at = now() where wizard_key = '<key>' and completed_at is null and discarded_at is null`.

### Rules the framework enforces
- Next validates the current step; the step list only jumps to finished steps or the first unfinished one; every
  active step is validated again before the commit; skipped steps' answers never reach the commit.
- Focus moves to the step heading on every step change; errors are announced (`role="alert"`) and each invalid input has
  `aria-invalid` and `aria-describedby` pointing at its message.
- `setup_progress`: readable only by holders of the wizard's permission in the same department (personal drafts only by
  their author); written only through `app.save_setup_progress`, `app.complete_setup_progress` and
  `app.discard_setup_progress`; audited; rows are kept (discard marks them). The browser never chooses the permission.

### Add a member (reference)
Identity → rank and assignment → roles (only roles the caller may grant; whole department or their station) → credentials
(expiry calculated from the type and previewed) → department fields → invitation → review. Saved in one transaction by
`addMemberFromWizard`; certificates are attached on the done screen. Needs `admin.members.manage`; the roles step needs
`admin.roles.manage` and the credentials step `credentials.manage` (each is skipped without it).

### Department setup (reference)
Basics (name, time zone, terminology) → modules → org structure → ranks → shifts and platoons → shift pattern (draft; approve
it under Shift patterns after simulating) → credential types → seats → finish. Needs `admin.tenant.manage`; steps whose
permission or module is missing are skipped.

### Tests
`packages/db/tests/setup-progress.test.ts`, `packages/validators/tests/wizards.test.ts`, `apps/web/tests/wizard-state.test.ts`,
`apps/web/tests/admin-registry.test.ts`, `apps/web/e2e/admin-wizards.spec.ts`, `apps/web/e2e/admin-people.spec.ts`.

## Schedule views and schedule structure

Migration `20261128000500_schedule_structure.sql`. Pages: `/daily` (Daily summary), `/schedule` (My schedule, month),
`/admin/scheduling/setup` (scheduling setup wizard), `/admin/scheduling/patterns` and `/admin/scheduling/seats` (overviews).
Research 06 §1.2, §1.9 and §5 items 13–14. Nothing is department-specific: day starts, split points and claim limits are settings.

### Model
| What | Where |
|---|---|
| Schedule groups: units sharing a pattern (e.g. medic units 06:00, command 07:30) | `schedule_groups`; `org_units.schedule_group_id`; pattern = `config_versions` kind `schedule.pattern`, key `pattern_key` (`default` when a unit has no group) |
| Seat splits: `[{label, breaks: [hours after the shift start]}]` | `seats.splits` (written by `app.set_seat_splits`) |
| Operational day start ("Split Time of Day") and open-shift claim limits by employment type | `schedule_settings` (`app.save_schedule_settings`) |
| Saved daily/month filters (private to their author) | `schedule_view_prefs` (`app.save_schedule_view_pref`, `app.archive_schedule_view_pref`) |
| Partial open-shift claims | `open_shift_claims.claim_during`; `app.claim_open_shift_part`; `app.decide_claim` fills the piece and re-posts the rest |

Writes only through the `app.*` functions (department-wide `scheduling.config.manage`, checked in SQL); rows are archived,
never deleted; every table is audited. `app.claim_open_shift` now applies the employment-type limit too.

### Engine (`packages/schedule-engine/src/daily.ts`)
`operationalWindow`, `splitPieces` (wall-clock hours, DST-safe), `pieceBoundaries`, `seatCoverage` (assigned rows plus "Open" gaps),
`checkPartialClaim`, `platoonsOn`. `planRegularRoster` takes `StandingSeat.patternKey`; generation sets it from the unit's group
(falls back to `default` when that key has no approved version). Staffing (`evaluateStaffing`) already counts split pieces
minute by minute; `tests/staffing.test.ts` "split seats" covers it.

### Views
- **Daily summary** (`src/server/scheduling/daily.ts`, `app/(app)/daily`): one block per unit (its own start time), one row per
  seat piece: Start, Stop, Position, Member ("Open" when uncovered), Clock in/out (columns appear only when time-clock data
  exists; none is stored yet), Pay code (from the approved pay rules of the member's employee group). Sections: Extra hours
  (seatless shifts and time entries), Trades, Time off, Events (training sessions); each can be hidden. Day / week / month,
  filter by schedule group and unit, saved views.
- **My schedule**: the platoon on duty printed on every day (main pattern), chips for shifts, time off, trades, open shifts
  and events; toggles (`?show=`) and saved views. `[data-shift]` marks shift chips only.
- **Open shifts**: when the seat is split, members choose the whole shift or one piece; the server accepts only listed pieces.
  Pieces are cut from the open shift's own start, so a re-posted remainder is offered whole.

### Scheduling setup wizard
Operational day and claim limits (saved as you go) → shift patterns (one per key; approve each under Shift patterns after
simulating) → schedules (groups and which units follow them) → seats and splits → staffing rules (link) → review.
Registered as `scheduling-setup` (department progress, `scheduling.config.manage`).

### Templates
`DepartmentTemplate.additionalPatterns` (seeded as drafts) and `scheduleGroups` are optional. The Delaware County draft adds
a 07:30 `command` pattern and Medic/Command groups; assign Capt. 461/462 to Command after setup.

### Tests
`packages/schedule-engine/tests/daily.test.ts`, `staffing.test.ts` (split seats), `roster.test.ts` (several patterns),
`packages/db/tests/schedule-structure.test.ts`, `packages/validators/tests/schedule-structure.test.ts`,
`apps/web/tests/db/schedule-views.test.ts`.
## Leave engine and leave setup

Plan: `docs/superpowers/plans/2026-11-28-leave-engine-setup.md`. Pages: `/admin/leave/setup` (wizard), `/admin/leave` (overview).
Everything below is configuration; no department's numbers are built in.

### Leave setup wizard (`leave-setup`, needs `leave.manage`, department-wide progress)
Banks → leave types (bank, documentation, notice, audience, use limit) → accrual policy per bank (the rule workbench: guided
form, Advanced JSON, Simulate a year for a real or sample member, Approve) → finish. Each step embeds the existing forms, so
it saves as you go. A bank without a saved draft or approved policy blocks the policies step. `/admin/leave` lists banks,
types and policy status, holds the operational tasks (leave limits, balance adjustments, hours waiting to expire) and links
into the wizard.

### Use limits per leave type
`leave_types.use_limit_count` + `use_limit_period` (`calendar_year` or `rolling_12_months`) and `min_hours_per_use`.
`app.request_leave` counts the member's **pending and approved** requests of that type whose start date falls in the window
and refuses with `Use limit: <type> can be used at most N times per calendar year (M already requested or approved in YYYY).`
or `Minimum use: <type> must be at least H h each time (this request is X h).` (same wording as `checkUseLimit` in the engine).

### Accrual policy additions (all optional; older policies are unchanged)
| Field | Meaning |
|---|---|
| `anniversaryGrants: [{ years, hours }]` | one-off lump in the period containing the N-th hire anniversary, on top of the tier; not held back by the waiting period; fraction and cap apply |
| `earn.on` on `annual_front_load` | `MM-DD` (default `01-01`) or `anniversary` (each hire anniversary from year 1) |
| `earn.basis` on `per_hours_worked` | `worked` (default) or `paid_status`: hours worked plus paid leave (shifts freed by approved leave of a type that draws from a bank) |
| `carryover.maxAgeYears` | hours still unused N years after they were earned expire, oldest first (FIFO lots; uses, expiries and negative adjustments consume the oldest lots) |
| `carryover.ageExpiryNeedsApproval` | aged hours are held in `leave_expiry_reviews` instead; a department-wide leave manager expires them or keeps them with a reason (`app.decide_leave_expiry`) on `/admin/leave` |

The worker checks age at the end of each completed accrual period: an `expire` ledger row (`run_key age:<date>`) or a held
review (one per member, bank and date). Held and kept hours count as already gone, so they are never proposed twice.
Expiring a held review posts `expire` with `run_key age-review:<id>`, at most the current balance. The ledger stays append-only.

### Tests
`packages/schedule-engine/tests/accrual-rules.test.ts`, `packages/validators/tests/leave-setup.test.ts`,
`packages/db/tests/leave-engine.test.ts`, `apps/worker/tests/db/leave-accrual.test.ts`, `apps/web/e2e/leave-admin.spec.ts`.
## Trade rules

Plan: `docs/superpowers/plans/2026-11-28-trade-rules.md`. Pages: **Admin → Scheduling → Trades** (`/admin/scheduling/trades`),
wizard `/admin/scheduling/trades/setup` (key `trade-rules`, department-wide progress, needs `scheduling.config.manage`).

Every rule is optional (off until set) and generic; a department switches on what its contract says.

| Rule | Setting | Checked |
|---|---|---|
| Eligibility | minimum combined balance across chosen leave banks | both members |
| Payback window | most days between the two shifts of the swap (both dates are always recorded) | the trade |
| Continuous hours | most hours in a row including the traded shift (shifts that touch end to start count as one stretch) | both members |
| Vehicle warning | after N h in a row: "must not drive" | warning only, never blocks |
| Same-day trades | a shift given away that starts within N h; at most M per rolling K months (pending and approved count; withdrawn, declined, denied do not) | the member giving it away |
| Normal schedule only | both shifts must be type `regular` (overtime, holdover, already-traded shifts cannot be traded) | both shifts |
| No-show bar | N no-shows within W months bar the member for B months | both members |

- **Enforced in SQL** by a `before insert or update of status` trigger on `shift_trades` (`app.trade_rules_guard`): when a trade
  is requested, and again when the counterparty accepts. The first failing rule refuses with `Trade rule: <reason>`. Reasons that
  reveal another member's leave balance or no-show history are replaced by a neutral sentence for the other party.
  `request_trade` / `respond_trade` were not changed.
- **Same-day trades:** the trigger freezes `requester_unforeseen` / `counterparty_unforeseen` on the trade (so changing the rule
  later does not rewrite history) and notifies the duty officers: members holding `scheduling.roster.edit` department-wide or over
  the shift's station (`duty_officer_notified_at`).
- **No-shows** (`trade_no_shows`): an officer with roster edit at the shift's station records one after the shift starts
  (`app.record_trade_no_show`). The shift's hours are charged, unpaid, as a negative `adjust` ledger entry to the configured bank of
  the member who traded the shift away (default) or of the no-show. `app.void_trade_no_show` (reason required) reverses the charge
  and lifts any bar it caused. Rows are never deleted.
- **Storage:** `trade_rules` (one row per department) and `trade_rule_banks` (removed banks are kept with `included = false`);
  written only by `app.save_trade_rules(jsonb)`; audited; readable by every member. `app.trade_rules_doc()` returns the
  document (`TradeRules` in `@soma/validators`). Rules take effect when saved; history is in the audit log (no effective dating).
- **Explain:** `app.trade_rule_check` returns one row per rule and member (`rule`, `severity` block/warn/info, `ok`, `message`).
  The wizard's **Try it** step calls `app.preview_trade_rules` (department-wide `scheduling.config.manage`) with the draft rules,
  so the preview is exactly what enforcement would say. `describeTradeRules` (`@soma/schedule-engine`) gives one sentence per rule.
- **Overtime flag (pay integration point):** `tradeHoursCountTowardOvertime` is stored on `trade_rules` and readable by
  `tradeHoursCountTowardOvertime(tx)` in `apps/web/src/server/scheduling/trade-rules.ts`. The pay engine is not changed here: the pay
  rules owner applies it with `withTradeOvertimeFlag(payRules, flag)` (`@soma/schedule-engine`, sets
  `assignments.trade.countsTowardFlsa`) before `computePay`. Until then the pay rules' own `trade` setting decides.
- **Not yet:** crediting the absent member "as if worked" in pay; making a no-show shift unpaid in pay (the ledger charge is
  recorded, pay does not read it yet); a gap tolerance for "continuous" hours; effective-dated rule versions; showing rule
  reasons to members before they propose (they see the refusal reason).
- **Tests:** `packages/db/tests/trade-rules.test.ts`, `packages/validators/tests/trade-rules.test.ts`,
  `packages/schedule-engine/tests/trade-rules.test.ts`, `apps/web/e2e/trade-rules.spec.ts`.
## Pay extensions: leave and overtime, comp time, add-ons, supplements, holidays

Migration `20261128000200_pay_extensions.sql`. Engine: `packages/schedule-engine/src/pay.ts`, `holidays.ts`. Pages: **Admin → Pay** (rule builder), **Admin → Holidays** (`/admin/holidays`, wizard `/admin/holidays/new`). Nothing is department-specific: every value is the department's own answer.

All new pay-rule settings are optional, so existing rules keep working:
- **`leaveOvertime`** (per leave type key): `mode` `none` | `all` | `scheduled_only`, and `overtimePortionCode`. Scheduled-only leave counts toward the threshold for scheduled shifts, but extra hours (overtime, holdover, callback, and every recorded time entry) are measured without it. With an overtime-portion code, leave hours above the threshold are paid at the work period's overtime multiplier under that code. Leave types not listed follow their *counts as time worked* flag.
- **`compTime`**: `multiplier` (accrual), `useMultiplier` (comp leave taken and payouts), `useByDays` (lots expire oldest first; `compTimeLots`), `cap` (overtime above it is paid in cash), `payoutCode`. Members ask for payouts (`app.request_comp_payout`, within their balance net of open requests); payroll approves or denies (`app.decide_comp_payout`); either may cancel before payment. Closing a period pays approved payouts and posts expiries to the leave ledger; reopening reverses both and returns payouts to approved.
- **`adders`**: dollars per hour, with eligibility (shift types, minimum consecutive hours on the shift, rank keys, role keys) and `includeInOvertimeRate` (overtime hours pay the add-on × the overtime multiplier). Facts come from `app.pay_member_facts` (pay viewers need not hold credential or admin rights).
- **`supplements`**: a yearly amount per credential type, paid as `amountPerYear / installments` each pay period while the credential is valid on the period's last day.
- **`holidays`** policy: `payCode`, `defaultElection` (`pay` | `comp`), `compFactor`, `electionWindow` (`pay_period` or N `days` after the observed date). The calendar lives in `holidays` (fixed date, nth weekday, or explicit date; observed rule none / nearest / next / previous weekday; hours). Members record a choice with `app.elect_holiday` (append-only; latest timely choice wins; payroll may record for anyone). A holiday is credited in the pay period holding its observed date.

Explain and simulate: `describePayRules` covers every setting; simulation lines show their source (leave, holiday, add-on, supplement, comp payout), comp credited / paid out / expiring / over-cap, and the engine's reasons for the draft. The CSV labels each kind.

Tests: `packages/schedule-engine/tests/pay-extensions.test.ts`, `holidays.test.ts`; `packages/db/tests/pay-extensions.test.ts`; `packages/validators/tests/pay.test.ts`, `pay-wizards.test.ts`; `apps/web/tests/rule-specs.test.ts`.

Not yet: a pay-rules wizard UI (step schemas and `payWizardDefaults` / `payRulesFromWizard` exist in `@soma/validators`), member-facing pages for holiday elections and payout requests (the SQL functions exist), and a payout review list for payroll.
## Documents, forms, custody and roles wizards

Plan: `docs/superpowers/plans/2026-11-28-admin-wizards-docs-forms-custody.md`. Every admin page opens with an overview
(`src/components/admin-overview.tsx`: what this is, what is set up, what to do next).

| Wizard | Page | Saves through |
|---|---|---|
| Document library setup (folders → folder access → SOG numbering → acknowledgement rules) | `/admin/documents/setup` | `saveFolder` (as you go), `app.save_module_policy('documents', …)` |
| Publish a document or SOG (upload → folder and details → version and effective date → readers → review) | `/admin/documents/publish` | `publishDocumentFromWizard`: `create_document`, `add_document_version`, `publish_document_version`, `assign_reading` in one transaction |
| New form (purpose → questions with live preview → conditional questions → signature and approval → review) | `/admin/form-definitions/new-form` | `createFormFromWizard`: `save_form_definition` (+ `publish_form_definition`) |
| Controlled-substance setup (locations → catalogue → counts → witness → seals → review) | `/admin/custody/setup` | existing custody forms (as you go), `app.save_module_policy('custody', …)` |
| New role (name → capabilities in plain words → fine-tune → review) | `/admin/roles/new` | `saveRole` |

- **Module policies** (`module_policies`, migration `20261128001000`): one row per department and module (`documents`,
  `custody`), written only by `app.save_module_policy` (module manage permission, department-wide), version bumped on
  every save, audited. Schemas: `documentPolicySchema`, `custodyPolicySchema` in `@soma/validators` (`admin-wizards.ts`);
  loaders `src/server/module-policies.ts` fall back to defaults.
- The **documents policy** drives the reminder job: `ack.remindBeforeDays` (0 = off, default 7) and
  `ack.overdueEveryDays` (default 7). Its numbering scheme feeds "Use the next free number" (`nextDocNumber`).
- **Reading audiences** may name ranks and shifts as well as stations and roles:
  `{ org_unit_ids, role_ids, rank_ids, shift_ids }` or `{ all: true }` (`audienceFromStep`).
- The **custody policy** is a record of the department's rules shown to members; it does not change the ledger or its
  witness rules. The custody pages keep the TEST MODE notice.
- **Capability groups** for the role wizard: `src/lib/capability-groups.ts`. A permission added later that is in no group
  appears under "Other"; add it to a group when it has a plain-language home.

Tests: `packages/db/tests/module-policies.test.ts`, `packages/validators/tests/admin-wizards.test.ts`,
`apps/web/tests/capability-groups.test.ts`, `apps/web/e2e/admin-wizards-docs.spec.ts`.
## Time sign-off (pay-period time sheets)

Plan: `docs/superpowers/plans/2026-11-28-time-signoff.md`. Pages: `/timesheets` (my periods), `/timesheets/[start]`
(guided sign-off), `/timesheets/approvals`, `/timesheets/board`, `/admin/time-signoff` and `/admin/time-signoff/setup`
(wizard). Module `pay`. Migration `20261128000800_time_signoff.sql`.

### What happens
- **Member (guided, `timesheet.sign`):** from the last day of a pay period, a member opens the period and walks two steps:
  each time record (start, stop, unit, position, pay code or leave type, worked or time off, hours) is marked **Hours
  verified** or **Different hours** with the hours and a note; then they read the department's statement, tick to agree
  and type their name. The records are re-read by `app.sign_time_sheet` at the moment of signing and stored as a snapshot
  with the statement and approval chain in force.
- **Records** are the pay calculation's inputs (`app.time_signoff_record_rows`): scheduled shifts (not kelly days), shifts
  given up for approved leave, and active time entries, dated by local start day. The pay code comes from the group's
  pay rules approved on the period's first day (`assignments.<type>.code` → `pay_codes.label`); leave shows its leave type.
- **Approval chain (`timesheet.approve`):** up to 5 steps, each `covering` (a grant covering the member's station and
  shift, same rule as time entries) or `department` (department-wide grant). Each step **approves**, **returns** with a
  comment (the member is notified and signs again as a new submission), or **corrects** (approves with corrections: each
  is a new `time_record_corrections` row holding the original record). Nobody approves their own sheet; one person never
  takes two steps of the same submission. No steps = signing is final.
- **Status board:** payroll (`pay.view`/`pay.manage`) and department-wide approvers see everyone with time in the period;
  covering approvers see their members (`app.time_signoff_board`). Status is the view `time_sheet_status`
  (`not_signed`, `pending`, `returned`, `approved`).
- **Payroll close:** policy `close_mode` `off` / `warn` / `block` and `close_requires` `signed` / `approved`. Warn shows the
  outstanding members on `/pay` and needs **Close anyway**; block hides the button and the database refuses the close
  (trigger `time_signoff_close_guard` on `pay_period_closes`).
- **Reminders:** worker job `time-signoff-reminders` (daily) works out pay periods that ended in the last 35 days from the
  approved `default` pay rules and calls `app.send_time_signoff_reminders`, which reminds members with time who have not
  signed (or were returned), every `reminder_every_days` from the period's last day, logged per day; closed periods are
  skipped. The message says overdue after `deadline_days`.

### Rules
- Every table is append-only (`app.insert_only_guard`), audited, with no direct writes; the policy is versioned by
  inserting a new row (the newest is in force). Signed submissions keep the statement and chain they were signed under.
- Corrections do **not** change pay automatically: payroll applies them (void and re-record a time entry, or change the
  roster). The approvals page and board show them.
- Starter roles: `timesheet.sign` for working roles; `timesheet.approve` for company officers, shift commanders and chief
  officers (appended in `packages/templates/src/roles.ts`). Existing departments add them under Admin → Roles.

### Tests
`packages/db/tests/time-signoff.test.ts`, `packages/validators/tests/timesheets.test.ts`,
`apps/worker/tests/db/time-signoff-reminders.test.ts`.
## CE renewal tracking

Plan: `docs/superpowers/plans/2026-11-27-leave-audience-and-ce-renewal.md` §2, as built in
`docs/superpowers/plans/2026-11-28-ce-renewal.md`. Pages: `/training/renewals`, `/training/renewals/[memberId]`
(+ `/export?profile=&credential=&format=csv|pdf`), `/admin/training` (overview), `/admin/training/setup` (wizard).

### Model (migration `20261128000600_ce_renewal.sql`)
- **`ce_buckets`**: tenant-named components (e.g. National / Local / Individual) and topics (e.g. Airway). Names only.
- **`ce_profiles`**: one key per renewal, many versions, attached to a **credential type**. `rules` jsonb:
  `{totalHours, components:[{key,label,hours,topics:[{key,label,hours}]}], caps:[{format,maxHours}], overflow}`. Any
  figure may be blank (null = unverified). Drafts are edited in place (`app.save_ce_profile_draft`); approval
  (`app.approve_ce_profile`) needs every figure filled in **and a named source**, sets the effective date and ends the
  earlier open version. Approved versions are frozen by a trigger; versions never overlap.
- **`ce_course_credits`**: how a course counts (`profile_key` null = every profile; `hours` null = all attended hours).
  Replacing archives the old lines. Courses gain `ce_course_number` and `delivery_format` (free-text code used by caps).
- **`ce_allocation_overrides`**: append-only. `assign` / `exclude` / `auto` for one (enrollment, profile), with a reason.
  Newest row wins. Department-wide `training.attendance.manage`; nobody overrides their own credit.
- **No copy step.** Credit is read from `training_attendance_current` every time (`app.ce_class_credits`), so completing a
  class applies it to every matching renewal, and corrections or cancellations flow through.
- Reads are batched by member and scoped by `app.training_can_view_member`: `ce_renewal_credentials`,
  `ce_class_credits`, `ce_planned_classes`, `ce_overrides`.

### Evaluation (`packages/schedule-engine/src/ce-renewal.ts`)
`ceRenewalStatus` is pure. Window = the member's current credential (issued to expires, inclusive; a renewal is a new
row, so a fresh window). Oldest credits first; format caps; each hour used once per profile but counted in every
profile; unknown components go to the overflow component; surplus beyond a component's minimum moves to overflow
(newest untopiced hours first). Status: `met`, `on_track`, `due_soon` (90 days), `at_risk` (booked classes cannot cover
what is left, within 180 days), `lapsed`. A blank figure marks the result unverified and never `met`.
`pickCeProfileVersion` uses the approved version in effect on the expiry date, else the newest draft (shown as not
approved). Glue and exports: `apps/web/src/server/training/ce-resolve.ts`; loaders `ce.ts`; PDF writer `src/server/pdf.ts`.

### Who sees what
Members: their own renewals. `training.compliance.view`: members in scope (unit or department), with filters by
station, status and "expiring within N days". Configuration: department-wide `training.course.manage`.

### Starter data
`EXAMPLE_CE` in `packages/templates/src/training.ts`: buckets, and three draft profiles labelled **EXAMPLE … (unverified)**
with every hour figure blank. No registry or state hour figure is in code or seed data.

### Tests
`packages/schedule-engine/tests/ce-renewal.test.ts`, `packages/db/tests/ce-renewal.test.ts`,
`packages/validators/tests/ce.test.ts`, `packages/templates/tests/templates.test.ts`, `packages/db/tests/templates.test.ts`,
`apps/web/tests/ce-resolve.test.ts`, `apps/web/tests/db/ce-renewals.test.ts`, `apps/web/e2e/training-renewals.spec.ts`.
## CSV import (admin wizard)

Plan: `docs/superpowers/plans/2026-11-28-csv-import-wizard.md`. Page: `/admin/import` (Admin → People → Import); one import:
`/admin/import/<id>` (progress, rows, report, undo).

### Steps
1. **What to import**: members, credentials, training courses or inventory items (only targets whose module is on and whose
   permission the caller holds).
2. **Upload**: a CSV parsed on the server (`decodeCsv` / `parseCsv` in `@soma/importers`): at most 2 MB, 5000 rows, 100
   columns, 2000 characters per cell; binary files refused; UTF-8 with a Windows-1252 fallback. Stored as a **draft**
   (`app.create_import_draft`), cells as uploaded.
3. **Match the columns**: suggested from the headings (field key, label and aliases, ignoring case and punctuation). Choices
   can be saved as a named template (`app.save_import_template`; same name replaces) and reused.
4. **Check every row** with the target's validator, which uses the app's own zod schemas (`memberSchema`,
   `memberCredentialRowSchema`, `trainingCourseSchema`, `itemSchema`); problems are listed per row and cell. A key repeated
   within the file (same employee number, SKU…) is refused. Rows with problems are skipped only after ticking a box.
5. **Dry run**: create / update / skip / cannot-import counts, read-only.
6. **Commit**: the server validates and plans again, stores the plan (`app.queue_import_batch`, idempotent) and queues the
   worker job `csv-import`. The batch page refreshes until it finishes and offers the per-row **report** (CSV; the original
   cells plus result, details and record id; formulas defused with `csvCell`).
7. **Undo** (`app.request_import_undo`, job `csv-import-undo`): created members are marked separated (unless they have signed
   in), credentials revoked, courses archived (`app.archive_training_course`), items archived; updates are reversed only when
   the record still has the imported values. Nothing is ever deleted.

### Rules
- **Blank cells never erase** a stored value; on create, defaults apply (employment type `other`, item category `medical`,
  unit `each`, minimum attendance 100 %). Dates: `YYYY-MM-DD` or `M/D/YYYY`; impossible dates are refused.
- Matching: members by employee number, else email (both given and pointing at different members = error); credentials by
  member (employee number or email) + type + issue date (same = skip; a different date is a renewal); courses by key (made
  from the name when there is no key column); items by SKU, else name.
- **Writes run as the user**: the worker opens one transaction per row with the importer's claims and `role authenticated`,
  checks the target's permission department-wide (`app.has_permission_dept`), then writes through the same statements and SQL
  functions as the admin pages (RLS, scope checks and the audit trigger apply; the audit reason is `CSV import: <file>`). The
  row's result is recorded in the same transaction, so retries never apply a row twice. If the user loses the permission,
  the rest of the batch fails with a message.
- Tables `import_templates`, `import_batches`, `import_rows`: readable by holders of the batch's target permission; no direct
  writes; batches and templates audited (`import_rows` is itself the per-row log).
- Credentials also need `credentials.view` (finding an already recorded credential reads `member_credentials`).

### Add a target
Write `packages/importers/src/targets/<name>.ts` implementing `ImportTarget` (fields with aliases, `permission`, `module`,
`loadRefs`, `validate` with the app's zod schema, `fileKeys`, `plan`, `write`, `undo`), append it to `IMPORT_TARGETS` in
`registry.ts`, add validation tests to `packages/importers/tests/targets.test.ts` and a job test to
`apps/worker/tests/db/csv-import.test.ts`. The wizard, tables and jobs are generic. If the nav item's `anyOf` in
`admin-registry.ts` does not yet cover the new permission, append it.

### Tests
`packages/importers/tests/{csv,targets}.test.ts`, `packages/db/tests/csv-import.test.ts`,
`apps/worker/tests/db/csv-import.test.ts`, `apps/web/e2e/admin-import.spec.ts`.
## Inventory depth: cabinets, kits, schedules and maintenance

Plan: `docs/superpowers/plans/2026-11-28-inventory-depth.md`. Migration `20261128000700_inventory_depth.sql`. Everything is
department data entered through wizards: **Inventory setup** (`/admin/inventory/setup`), **Asset setup**
(`/admin/assets/setup`) and **Checklist setup** (`/admin/checklists/setup`). The admin pages `/admin/inventory`,
`/admin/assets` and `/admin/checklists` are overviews with archive/restore and a link to their wizard.

- **Unit types are asset types.** A cabinet type lists items with a PAR; `unit_type_cabinets` says which cabinets a unit
  type carries. A unit inspection (`/checks/unit/[assetId]`) counts each cabinet (on hand, expiry, lot) with
  `app.record_cabinet_check`; lines below PAR open one supply request for the difference.
- **Kits**: kit types with contents and PAR and the flags track-by-ID, sealed and inspect. Kits sit on a unit, with a
  person, or in stock (`/inventory/kits`). `app.verify_kit` records presence (a sealed kit's seal must match);
  `app.inspect_kit` counts the contents and records the new seal.
- **Supply requests** (`/inventory`): open → filled or cancelled (`app.close_supply_request`, cancel needs a reason).
  Filling does not move stock. The **reorder list** is `reorder_needed`: par levels where on hand ≤ `min`; order up to `par`.
- **Multiple-choice checklist items**: `kind: 'choice'` with 2–20 options, each `pass | warn | fail`, optionally
  `requires_comment`. Answers are `{ choice, comment }`; warnings are counted in `checklist_completions.warn_count`.
  The builder in `checks/builder.tsx` sends the items as JSON; the old text format still parses.
- **Checklist schedules** per unit type: daily, weekly on a weekday, or on demand, for chosen asset statuses. The view
  `checklist_due` lists, per unit, whether the current period has a completion (department time zone).
- **Maintenance**: maintenance types; schedules per asset type every N days after it was last done (or since in
  service) or every year on a date. `app.record_maintenance` writes an asset `maintenance` event; `maintenance_due` gives
  `overdue | due (30 days) | ok`.
- Counts, count lines, kit events and supply request lines are append-only. No new permissions: configuration needs the
  department-wide manage permission of its area; counts need `inventory.check.perform` at the unit.

Tests: `packages/db/tests/inventory-depth.test.ts`, `packages/validators/tests/inventory-depth.test.ts`,
`apps/web/e2e/inventory-depth.spec.ts`.
