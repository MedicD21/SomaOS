# Admin wizards: documents and SOGs, form builder, custody, roles and the remaining admin pages

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Source:** owner direction, 2026-11-28: generic and configurable for any department; every admin section is set up
through a step-by-step wizard, so even one task (publishing one SOG) is guided. Builds on
`2026-11-28-admin-wizards-foundation.md` (registry, wizard framework, setup progress).

## What was built
1. **Documents and SOGs.** `/admin/documents` overview; **Document library setup** wizard (folders → who can view each
   folder → SOG series and numbering → acknowledgement rules: audience, due days, typed name, statement, reminder timing
   → review); **Publish a document or SOG** wizard (upload → folder and metadata, with "next free number" in a series →
   version and effective date, major or minor → readers by station, role, rank or shift → review). New nav item **SOGs**
   (`/admin/sogs`): published SOGs and policies with reading progress.
2. **Form builder.** **New form** wizard at `/admin/form-definitions/new-form` (purpose → questions with live preview →
   conditional questions → signature and approval → review and publish). The advanced builder is unchanged and linked.
3. **Custody.** **Controlled-substance setup** wizard (custody locations → drug catalogue → count schedule → witness
   rules → seal rules → review). TEST MODE notice on the custody admin page and the wizard. Ledger semantics unchanged.
4. **Roles, Grants, Custom fields, Settings, Audit log**: overview with "what this is / what to do next"; **New role**
   wizard choosing permissions by plain-language capability groups.

## Data
- Migration `20261128001000_module_policies.sql`: `module_policies` (tenant, module, data jsonb, version) with RLS read by
  module permissions, no direct writes, audit trigger, no deletes; `app.save_module_policy`. `app.resolve_audience` and
  `app.assign_reading` accept `rank_ids` and `shift_ids`. `app.send_reading_reminders` reads the reminder timing from
  the documents policy (defaults unchanged); new reminder kind `before` for a before-due day count other than 7.

## Review focus
1. Only department-wide `documents.manage` / `custody.manage` can save a policy; isolation; no direct writes (DB test).
2. The publish wizard writes the document, version, publication and reading in one transaction.
3. The custody policy is informational: no ledger function reads it.
4. The role wizard offers only permissions the caller holds department-wide (the database refuses others anyway).

## Tasks
- [x] DB test first, migration, `pnpm test:db` for the new test, readings and RLS coverage.
- [x] Validators and tests (`admin-wizards.ts`).
- [x] Documents overview, library setup wizard, publish wizard, SOGs page, registry and probes.
- [x] New form wizard; form builder overview.
- [x] Custody setup wizard and overview.
- [x] New role wizard, capability groups and test; overviews for the other admin pages.
- [x] E2E `admin-wizards-docs.spec.ts`; docs.

## Known limits
- A file uploaded in the publish wizard and then abandoned stays as an unused attachment (never visible to members).
- Forms have no per-form audience yet: everyone with `forms.submit` can fill in a published form.
- Count schedule, witness and seal rules are recorded and shown; nothing enforces or schedules counts from them yet.
- Grants, custom fields, settings and the audit log got overviews, not new wizards (their forms are already single steps).
- New reading defaults (`dueDays`) are used by the publish wizard; a major revision re-opened automatically keeps the
  14-day default of `app.create_reading`.
