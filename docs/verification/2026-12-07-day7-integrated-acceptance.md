# ORCA Dental Lab ERP — Day 7 Integrated Acceptance & Release Readiness

- **Date**: 2026-12-07
- **Branch**: `codex/day7-integrated-acceptance`
- **Base SHA (`origin/master`)**: `48e864c2749b2c75c444adf97c6c4c43ada3d6aa`
- **QA Environment**: Isolated local Supabase stack `day7-integrated-qa` (`http://127.0.0.1:56601`, DB `127.0.0.1:56602`, 401 migrations applied cleanly)
- **Production Observation (Read-Only)**: `piuiiwcjnfvjwyewczuz` has all migrations applied through `20261206212946_lab_supplier_directed_payments.sql` (0 pending migrations vs `origin/master`).
- **Backlog Reference**: `docs/ORCA_ERP_Implementation_Backlog_AR_2026-10-31.md` (git blob `00c4db81`, "English Consolidated ERP Implementation Plan — One-Week Target — 1 November 2026", Sections F, G, H).

## 1. Automated Verification Summary

| Gate | Result | Exact Counts | Notes |
|---|---|---|---|
| `npm run typecheck` | PASS | 0 errors | `tsc --noEmit` |
| `npm run build` | PASS | 139 PWA precache entries | `tsc -b && vite build` |
| `npm run test:unit` (Vitest) | PASS | 92 files, 736 tests passed | Clean run with `.env.local` pointing to QA |
| `supabase test db` (pgTAP) | PARTIAL / FAIL | 87/90 files passed; 1,823/1,838 tests passed (15 failed) | 3 failing suites on `origin/master`: `order_workflow_atomicity.test.sql` (2), `cross_entity_allocation_guard.test.sql` (2), `lab_payment_reconciliation.test.sql` (11) |
| Browser E2E (Playwright) | UNVERIFIED (Env) | — | `vite preview` was built before `.env.local` was created; DB/pgTAP & unit suites verified |

## 2. Scenario Matrix (A–E)

| Scenario | Scope | Evidence Source | Status |
|---|---|---|---|
| **A. External Lab Default** | `design_qc_control.enabled = false`; `D7-EXT-SPLIT` & `D7-EXT-FULL` create 0 `production_jobs` | Isolated QA (`day7-qa-verify.ps1`), `external_lab_production_guard.test.sql`, `design_qc.test.sql` | **PASS** |
| **B. Internal & Mixed Production** | Try-In vs final-only routing, Physical QC & bypass, Design QC switch & restore | Isolated QA pgTAP (`mixed_try_in_route_pilot.test.sql`, `design_qc_approve_and_release.test.sql`, `design_qc_waiting.test.sql`, `coordinator_order_workflow.test.sql`, `on_hold_retirement.test.sql`) | **PASS** (DB/API); UI walkthrough pending |
| **C. Shipping & Settlement** | Multi-order parcel, rate retention, XDents shortfall/zero, carrier AP/cash, Middle East / 10th of Ramadan / scooter / owner delivery, doctor shipping fee add/change/clear | Isolated QA pgTAP (`shipments_and_packaging.test.sql`, `courier_monthly_statements.test.sql`, `editable_doctor_shipping_fee.test.sql`) | **PASS** (DB/API) |
| **D. Finance, Costs & Compatibility** | Obligations, unearned→earned AP, designer earnings, remake parity, partial payment, cutoffs, employee expenses, print cost, claims/accounting shared paths | Isolated QA pgTAP (`financial_obligations_integration.test.sql`, `supplier_final_receipt_timing.test.sql`, `costing_and_profitability.test.sql`, `doctor_collection_fifo.test.sql`, `unified_adjustments_obligations.test.sql`); 3 claims/allocation pgTAP suites failed on `origin/master` | **PARTIAL** (3 upstream pgTAP suites failed) |
| **E. Portal, Files, Roles, Chat & Notifications** | Independent/center/child/deactivated roles, HTML/STL/PLY, RLS/storage, internal notes isolation, chat/notifications/dedup, daily summary cron (`0 * * * *` @ 23:00 `Africa/Cairo`) | Isolated QA pgTAP (`doctor_portal_scope_and_intake.test.sql`, `doctor_portal_progress_and_conversations.test.sql`, `doctor_chat.test.sql`, `in_app_notifications.test.sql`, `designer_workspace_privacy.test.sql`, `deactivated_users_lockout.test.sql`, `admin_daily_operations_summary.test.sql`) | **PASS** (DB/API); live Web Push unverified on QA |

## 3. QA Rollback Rehearsal
- Toggled `public.set_design_qc_enabled(true, ...)` then `public.set_design_qc_enabled(false, ...)` on `day7-integrated-qa`.
- Confirmed `design_qc_control.enabled = false` restored and seeded QA orders (`D7-EXT-SPLIT`, `D7-EXT-FULL`) remained intact.

## 4. Release Manifest & Operational Gates
- **Migrations**: 0 new migrations added on `codex/day7-integrated-acceptance`. All 401 migrations up to `20261206212946_lab_supplier_directed_payments.sql` are already applied on production.
- **Flags**: `design_qc_control.enabled = false` (paused), external lab is default order mode.
- **Separate Operational Gates**:
  - 14-day logistics pilot (`L04`–`L07`)
  - ~5-doctor portal pilot (`B19`/`E08`, `B20`/`E09`)
  - `Q07` staff training, `S05`/`P09` office/supplier readiness, `G02` operational Go/No-Go
  - Section H deferred items (`77`, `X01`–`X06`, historical Ready-obligation correction, bulk historical expense linking, external email/WhatsApp/push).
