# Trade rules — configurable rules enforced on shift trades, set up through a wizard

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Source:** owner direction 2026-11-28 (generic, configurable for any department; each section set up by a wizard) and
`docs/research/06-current-systems.md` §5 item 7 (one department's contract: 48 h sick/personal to be eligible, 90-day payback,
48 h continuous cap, no driving after 24 h, two same-day trades per 6 months, no-show charged unpaid, repeat no-shows barred).
Those values are examples only; nothing department-specific is shipped.

**Goal:** Optional trade rules, each with a plain-English reason, enforced in the database when a trade is requested or accepted;
a "Trade rules" wizard with a live preview ("A wants to trade with B on date X — allowed? why?"); no-show recording.

## Architecture
- Migration `20261128000400_trade_rules.sql`: `trade_rules` (one row per department), `trade_rule_banks`, `trade_no_shows`; three
  columns on `shift_trades`; `app.save_trade_rules`, `app.trade_rules_doc`, `app.trade_rule_check` (internal),
  `app.preview_trade_rules`, `app.record_trade_no_show`, `app.void_trade_no_show`; trigger `app.trade_rules_guard`.
- Validators: `trade-rules.ts` (document schema), step schemas and converters appended to `wizards.ts`.
- Engine: `describeTradeRules`, `withTradeOvertimeFlag` (pay integration point; `pay.ts` untouched).
- Web: `/admin/scheduling/trades` (rules, record/void no-shows), `/admin/scheduling/trades/setup` (wizard), nav item, wizard
  registry entry, setup-status probe, `Trade rule:` / `No-show:` errors passed through `friendlyDbError`.

## Global Constraints
RLS + isolation test, writes only through SQL functions with scope checks, audit, no hard deletes, axe, 390 px, plain English.

## Tasks
- [x] 1. DB tests first (`packages/db/tests/trade-rules.test.ts`), then the migration.
- [x] 2. Validators and engine with tests.
- [x] 3. Web pages, wizard, actions, registry entries.
- [x] 4. E2E `apps/web/e2e/trade-rules.spec.ts`; docs.

## Defaults applied (change in review)
- Rules apply when saved (no draft/approve, no effective dates); the audit log keeps history.
- Both members are checked for eligibility, hours and the no-show bar; a same-day trade counts against the member whose own
  shift is given away at short notice.
- A no-show is charged by default to the member the shift was traded away from (the contract example); configurable.
- "Continuous" means shifts that touch end to start; no gap tolerance.
- Duty officers = holders of `scheduling.roster.edit` department-wide or over the shift's station.
