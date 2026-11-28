# Pay-period time sign-off

**Source:** owner direction 2026-11-28 and `docs/research/06-current-systems.md` §1.8 (Aladtec "Payroll Verification":
members review every record, confirm "Hours Verified" or enter different hours and notes, sign; supervisor then
Director/Chief approve). Generic and configurable for any department; configured through a wizard; the member side is guided.

## Built
- [x] Migration `20261128000800_time_signoff.sql`: policies (versioned, append-only), time sheets, submissions (snapshot),
  decisions, corrections, reminder log; `time_sheet_status` view; functions for records, signing, deciding, board, close
  check, close guard trigger, reminders. DB tests.
- [x] Permissions `timesheet.sign`, `timesheet.approve`; starter role grants appended.
- [x] Validators and tests.
- [x] Member pages: `/timesheets`, guided `/timesheets/[start]`; approvals queue; status board.
- [x] Admin: `/admin/time-signoff` and the "Time sign-off setup" wizard (attestation → approval chain → deadlines and
  reminders → payroll close → review); nav item under Time, pay and leave; setup-status probe.
- [x] Payroll close warns or blocks per policy.
- [x] Worker reminder job.

## Not yet
- E2E spec (guided sign-off, approval, board, close warn/block).
- Corrections feeding the pay calculation automatically (payroll applies them today).
- Approver reminders/digests; per-group pay periods in the worker (it uses the `default` group's periods).
- "Records changed since signed" flag on the board.
