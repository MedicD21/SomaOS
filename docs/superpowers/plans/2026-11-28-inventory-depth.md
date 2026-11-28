# Inventory and asset depth — cabinets with PAR, kits, choice items, check schedules, maintenance, wizards

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Source:** owner direction 2026-11-28 (generic and configurable for any department, configured through step-by-step
wizards) and the Operative IQ structure in `docs/research/06-current-systems.md` §3 and §8.7 (unit types, cabinets with
PAR, kits with Track ID / Require Seal / Inspect flags, questionnaires per unit type with schedules, multiple-choice
answers, maintenance types, supply requests from inspections, supply-room reorder levels). No department values are
built in: every cabinet, kit, checklist, schedule and maintenance type is data the department enters.

**Builds on:** Phase 3a (`2026-11-25-phase-3a-assets-inventory.md`) and the wizard foundation
(`2026-11-28-admin-wizards-foundation.md`). The controlled-substance custody module is untouched.

## Architecture

Migration `20261128000700_inventory_depth.sql`. Same pattern as 3a: configuration tables are readable department-wide;
every write goes through a `security definer` function in `app` that checks scope in SQL; records are append-only.

| Feature | Tables | Functions | Who |
|---|---|---|---|
| Cabinets with PAR | `cabinet_types`, `cabinet_type_items (par)`, `unit_type_cabinets` (asset type → cabinets) | `save_cabinet_type` (replaces contents; removed lines archived), `archive_cabinet_type`, `set_unit_type_cabinets` | dept-wide `inventory.stock.manage` |
| Cabinet check | `stock_counts (kind 'cabinet')`, `stock_count_lines (par, on_hand, expires_on, lot)` | `record_cabinet_check(asset, cabinet, lines, note)`; one asset `check` event | `inventory.check.perform` at the unit's station |
| Kits | `kit_types (track_id, require_seal, inspect)`, `kit_type_items`, `kits (asset or member)`, `kit_events` | `save_kit_type`, `create_kit`, `assign_kit`, `archive_kit`; `inspect_kit` (count + new seal), `verify_kit` (present; seal must match) | manage: `inventory.stock.manage` at old and new unit; check: `inventory.check.perform` at the kit's unit, or the member it is checked out to |
| Supply requests | `supply_requests (open/filled/cancelled)`, `supply_request_lines` | opened by counts below PAR (quantity = PAR − on hand); `request_supplies` by hand; `close_supply_request` | close: `inventory.stock.manage` at the unit; cancel needs a reason |
| Multiple-choice items | `checklist_templates.items[].options[] {key,label,result pass/warn/fail,requires_comment}`; `checklist_completions.warn_count` | `valid_checklist_items` and `complete_checklist` replaced; answer `{choice, comment}` | as 3a |
| Check schedules | `checklist_schedules (template_key, asset_type, daily / weekly+weekday / on_demand, asset_statuses)`; view `checklist_due` | `set_checklist_schedule` (replaces the active one), `archive_checklist_schedule` | dept-wide `inventory.check.manage` |
| Maintenance | `maintenance_types`, `maintenance_schedules (interval days, or annual month/day)`; view `maintenance_due` (overdue / due within 30 days / ok) | `save_maintenance_type`, `set_maintenance_schedule`, `archive_maintenance_schedule`, `record_maintenance` (an asset `maintenance` event) | config: dept-wide `inventory.asset.manage`; record: `inventory.asset.event` at the unit |
| Reorder levels | `par_levels` (min = reorder at, par = order up to); view `reorder_needed` | `set_par` (3a) | `inventory.stock.manage` |

No new permissions. Views are `security_invoker`, so RLS on assets and completions applies.

## Web
- `/checks`: **Due now** (from `checklist_due`), **Unit inspections** (units whose type carries cabinets), recent checks
  showing failed and warning choices with comments. `/checks/unit/[assetId]`: scheduled checklists, one count form per
  cabinet (on hand, expiry, lot), kits with Verify and Inspect, recent counts.
- `/checks/[templateId]`: multiple-choice answers with a comment box (required when the option asks for it); `?asset=`
  preselects the unit.
- `/inventory`: open supply requests (mark filled or cancel), reorder list; `/inventory/kits`: add, move, archive kits.
- `/assets`: maintenance due; `/assets/[id]`: scheduled maintenance and **Record maintenance**.
- Admin overview pages (`/admin/inventory`, `/admin/assets`, `/admin/checklists`) list what is configured (archive and
  restore stay there) and link to their wizards. The checklist builder is structured (rows, answer type, options).
- Wizards (department progress, embed-existing-forms style): **Inventory setup** `/admin/inventory/setup` (locations
  and reorder levels → item catalogue → unit types and cabinets with PAR → kit types → checklists → checklist schedules →
  maintenance → review), **Asset setup** `/admin/assets/setup`, **Checklist setup** `/admin/checklists/setup`.

## Tasks
- [x] 1. DB migration + `packages/db/tests/inventory-depth.test.ts` (permissions, PAR validation, count → supply
  request, append-only, kits seal/track/inspect/verify and scope, choice validation and comments, schedules and due view,
  maintenance due, reorder view, isolation of every new table and view).
- [x] 2. Validators `inventory-depth.ts`, checklist choice items (`parseChecklistItemsJson`, `answersFromForm`,
  `choiceOf`) + tests.
- [x] 3. Server loaders and actions, pages, checklist builder, wizards, overview pages.
- [x] 4. E2E `e2e/inventory-depth.spec.ts`; `e2e/inventory.spec.ts` updated for the wizard.
- [x] 5. Docs.

## Defaults applied (change in review)
- **Unit type = asset type.** Operative IQ's unit types map onto asset types; no separate table.
- **Min/max reuses par levels** (`min` = reorder point, `par` = order up to) instead of a second table.
- A count must include every item in the cabinet or kit (zero is a valid count); a count below PAR opens one request
  per count. Filling a request does not move stock: receive or transfer as usual.
- A kit on a person (or in stock) is governed department-wide; the member it is checked out to may verify and inspect it.
- Weekly checks are due from the most recent chosen weekday until completed; "on demand" schedules are listed but never due.
- Annual maintenance dates must exist every year (no 29 February).

## Known limits
- Kit verification cannot record "seal broken" without an inspection: a mismatched seal is refused with a prompt to inspect.
- No per-asset maintenance due-date override (e.g. a manufacturer date on one monitor); schedules are per asset type.
- No automatic supply request from `reorder_needed`; it is a list.
- Expired items are recorded on count lines but not yet alerted.
