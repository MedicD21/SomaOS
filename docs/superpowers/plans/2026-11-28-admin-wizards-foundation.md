# Admin wizards foundation — grouped admin navigation, setup hub and guided wizards

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Source:** owner direction, 2026-11-28: every section must be easy to customise for any department, configured through
"a nice onboarding step by step instead of just a big page of settings". Even adding one employee should be guided.
Admin settings are "just listing a bunch of tabs on the side": group them, nest the items, and have each item open a
wizard-like workflow.

**Goal:** A foundation other feature slices build on: (1) a typed admin navigation registry with groups, (2) a setup hub
at `/admin` showing what is set up, (3) a reusable wizard framework that saves progress server-side, and (4) two
reference wizards (add a member, department setup). Later slices add their own nav items and wizards by copying the
recipe in `docs/DEVELOPMENT.md` ("Wizards and admin navigation").

**Nothing is department-specific.** Groups and items are product structure; every value a wizard writes goes through the
same server actions and SQL functions as the plain admin pages.

## Architecture

### 1. Admin navigation registry (`apps/web/src/lib/admin-registry.ts`)
- `ADMIN_GROUPS` (display order) and `ADMIN_ITEMS: AdminNavItem[]` with `{ group, href, label, description?, anyOf,
  module, wizard?, term? }`. Plain data and pure functions (no `server-only`), shared by the server layout, the client
  sidebar and unit tests.
- `visibleAdminSections(viewer)` filters by enabled module (`admin` always on) and permission held in any scope, applies
  department terminology, and drops empty groups. `src/server/nav.ts` wraps it as `visibleAdminSectionsFor(ctx)`; the
  main nav's Admin link derives its permissions from the registry.
- Sidebar `src/components/admin-nav.tsx`: one disclosure button per group (`aria-expanded`/`aria-controls`), the group
  holding the current page starts open, the current link has `aria-current="page"` (longest matching href, so
  `/admin/members/123` highlights Members). Under 768 px the whole menu folds behind an "Admin menu" button.
- `tests/admin-registry.test.ts` fails on duplicate hrefs, unknown groups or permissions, unknown wizards, an href
  without a `page.tsx`, or an admin page directory missing from the registry.

### 2. Setup progress (migration `20261128000100_setup_progress.sql`)
- `setup_progress (tenant_id, wizard_key, permission, subject_id null, user_id null, step_key, completed_steps,
  data jsonb, created/updated by/at, completed_at, discarded_at)`. One open row per (tenant, wizard, permission,
  subject, owner) by a partial unique index; finishing sets `completed_at`, "Start over" sets `discarded_at`; rows are
  never deleted.
- `user_id` null = department-wide progress (department setup, shared by every holder of the permission); set =
  personal draft (add member: two admins adding different people do not collide).
- RLS read: same tenant, caller holds the row's `permission`, and the row is department-wide or their own. No direct
  writes: `app.save_setup_progress`, `app.complete_setup_progress`, `app.discard_setup_progress` check the permission
  in SQL, validate keys, require a JSON object of at most 256 kB. Audit trigger.
- The permission is never taken from the browser: the server actions in `admin/wizard-actions.ts` look it up in the
  wizard registry (`src/components/wizard/registry.ts`).

### 3. Wizard framework (`apps/web/src/components/wizard/`)
- `types.ts`: `WizardDefinition<C>` (key, title, steps, review text, `commit`, optional `Done`) and `WizardStep<C>`
  (key, title, description, help, zod `schema` or `(context, data) => schema`, `defaults`, `skipIf`, `Component`,
  `summary`, optional `save` for save-as-you-go, `form: false` when the step embeds existing forms).
- `state.ts`: pure functions (init/resume, setValue, next with validation, back, goTo only to finished steps or the first
  unfinished one, re-validate everything before commit, route server field errors `"<step>.<field>"` back to their
  step, review sections, progress payload). Unit-tested in `tests/wizard-state.test.ts`.
- `wizard.tsx`: step list (`aria-current="step"`), focus moves to the step heading, error summary (`role="alert"`) plus
  inline errors (`aria-invalid`, `aria-describedby`), Back / Next / Save and exit / Start over, review with Edit links,
  final commit, done screen. Progress is saved after every Next.
- `fields.tsx`: `WizardText`, `WizardSelect`, `WizardCheckbox`, `WizardCheckboxGroup` bound to a step.
- `form-data.ts`: `toFormData` / `IDLE` to call existing `(prev, FormData)` server actions from a step or commit.

### 4. Reference wizards
- **Add a member** (`/admin/members/new`, replaces the add form on `/admin/members`): identity → rank and assignment
  (station, shift/platoon, start date) → roles (only roles the caller may grant; whole department or their station) →
  credentials (type, number, issued; expiry calculated and previewed) → department fields → invitation → review.
  `addMemberFromWizard` writes everything in **one transaction** with the helpers in `src/server/members.ts`, which the
  existing member and grant actions now also use. Certificates are attached on the done screen (files need the
  credential to exist).
- **Department setup** (`/admin/setup`): basics (name, time zone, terminology; saved with `saveSettings`) → modules
  (saved with `saveSettings`) → org structure → ranks → shifts and platoons → shift pattern draft → credential types →
  seats. The list steps embed the existing admin forms (`AddUnitForm`, `RankForm`, `ShiftForm`, `PatternForm`,
  `CredentialTypeForm`, `SeatForm`), so they save through the same actions and the lists refresh after each save.
  Finishing re-saves basics and modules and marks the wizard done.

### 5. Setup hub (`/admin`)
- One card per visible group with each item's status (Not started / In progress / Done) and "Continue setup" to the
  first item not done; the guided department setup is offered first.
- Status (`src/server/setup-status.ts`): a started department-wide wizard decides; otherwise a cheap probe per href
  (rows exist; for versioned config, draft = in progress, approved = done). Items without a probe show no status.

## Global Constraints
- Earlier constraints apply (RLS + isolation test per tenant table, scope checks in SQL, no hard deletes, audit, axe,
  390 px, plain English errors).
- Wizards never write tables directly: commits and step saves call existing server actions or SQL functions.
- No new permission: a wizard needs the permission of the page it replaces (`admin.tenant.manage`, `admin.members.manage`).

## Review Focus
1. Another tenant's progress is invisible; a user without the wizard permission can neither read nor save (DB test).
2. A personal draft is visible only to its author (DB test).
3. The browser cannot choose the permission a progress row is saved under (server action reads the registry).
4. Add member is atomic: a failing credential or grant leaves no member behind.
5. Roles the caller could not grant are not offered (the database refuses them anyway).

## Tasks
- [x] 1. DB: migration + `packages/db/tests/setup-progress.test.ts` (written first): isolation, no direct writes,
  resume, permission, personal drafts, complete/discard, validation, audit.
- [x] 2. Registry + grouped sidebar + `tests/admin-registry.test.ts`; update `e2e/staffing-admin.spec.ts` for collapsed
  groups (`openAdminNavItem` helper).
- [x] 3. Wizard framework + `tests/wizard-state.test.ts`; step schemas in `@soma/validators` (`wizards.ts`) with tests.
- [x] 4. Add-member wizard, shared member helpers, `addMemberFromWizard`; `e2e/admin-people.spec.ts` uses the wizard.
- [x] 5. Department setup wizard, setup hub, setup-status probes; `e2e/admin-wizards.spec.ts` (grouped nav, keyboard,
  phone, add member with stop and resume, department setup resume shown on the hub).
- [x] 6. Docs: "Wizards and admin navigation" in `DEVELOPMENT.md`; this plan.

## Defaults applied (change any of them in review)
- **Department setup order:** modules come second (not last) so later steps can be skipped for modules that are off,
  and credential types come before seats (seats require credential types).
- The shift pattern step saves a **draft** only; approving still happens on Shift patterns, because approval needs a
  simulation token (Phase 1e guard).
- The add-member wizard preselects the role keyed `member` when the caller may grant it.
- Groups without a page yet (Import, Trades, Holidays, SOG admin) are not listed; the slices that build those pages add
  their items.

## Known limits
- The setup hub probes say "something is configured", not "configured correctly".
- Editing an existing member still uses the single-page form on the member's page.
- Wizard step data is kept as typed (strings); the server re-validates on commit.
