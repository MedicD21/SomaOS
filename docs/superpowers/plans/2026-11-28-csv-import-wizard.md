# CSV import wizard

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Source:** owner direction, 2026-11-28: generic and configurable for any department; everything through step-by-step
wizards. Builds on `2026-11-28-admin-wizards-foundation.md` and the importer stub `2026-11-27-current-systems-importers.md`.

**Goal:** `/admin/import` (Admin → People → Import): choose a target, upload a CSV, map columns (auto-suggest, saved
templates), validate every row with the app's validators, dry run, commit in a background job with a per-row report, and
undo a batch by soft-archive. Targets: members, credentials, training courses, inventory items, through a registry.

## Architecture
- `packages/importers` (`@soma/importers`): CSV decode/parse with limits, formula-safe output (`csvCell`, `toCsv`), mapping
  (`suggestMapping`, `mappingProblems`, `applyMapping`), engine (`validateRows`, `planRows`, `countPlan`), and the target
  registry (`IMPORT_TARGETS`; one module per target with `validate`, `plan`, `write`, `undo`).
- Migration `20261128000900_csv_import.sql`: `import_templates`, `import_batches`, `import_rows`; functions
  `create_import_draft`, `discard_import_draft`, `queue_import_batch`, `request_import_undo`, `save_import_template`,
  `archive_import_template`. The permission is the target's, chosen by the server from the registry; SQL requires it
  department-wide. Jobs `csv-import`, `csv-import-undo`.
- Worker `apps/worker/src/jobs/csv-import.ts`: one transaction per row as the importing user (claims + `role authenticated`),
  result recorded in the same transaction.
- Web: `admin/import/{page,import-wizard,actions,status}`, `admin/import/[batchId]/{page,batch-actions,report/route}`,
  `src/server/imports.ts`. Wizard registry key `csv-import` (personal progress).

## Review Focus
1. A user without the target permission (department-wide) cannot upload, queue, undo or read batches (DB test).
2. The worker writes as the user; losing the permission mid-batch stops it (worker test).
3. Re-running a job applies nothing twice; queueing twice queues once.
4. Undo never deletes and leaves records changed since the import.
5. Report cells from the file cannot run as spreadsheet formulas.

## Tasks
- [x] 1. `@soma/importers` with tests (csv, mapping, target validation).
- [x] 2. Migration + `packages/db/tests/csv-import.test.ts`.
- [x] 3. Worker jobs + `apps/worker/tests/db/csv-import.test.ts` (all four targets, idempotency, permission loss, undo).
- [x] 4. Wizard, batch page, report route; nav item and wizard registry entry.
- [x] 5. `apps/web/e2e/admin-import.spec.ts`; docs in `DEVELOPMENT.md` ("CSV import").

## Defaults applied (change any of them in review)
- Blank cells never erase stored values; to clear a value, use the record's page.
- New members without an employment type get `other`; new items get category `medical` and unit `each` (the DB defaults).
- An undone member is marked **separated** today (members have no archive flag); one who has signed in is left alone.
- `import_rows` is not copied to `audit_log` (it is the per-row log; batches, templates and every written record are audited).
- Wizard progress is saved for holders of `admin.members.view`; other importers can import without resume.

## Not built
- **Training completions**: there is no SQL write function for an external completion record; completions only come from
  sessions (`complete_training_session`). Importing NinthBrain completion history needs a decision (one historical session
  per course and date, or a new "external completion" record) before a target can be added.
- Custom member fields, member assignments/roles, stock quantities, XLSX files, clearing values by import.
