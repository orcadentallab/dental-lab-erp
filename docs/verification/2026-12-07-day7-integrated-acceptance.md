# ORCA Dental Lab ERP — Day 7 Integrated Acceptance & Release Readiness

- **Date**: 2026-12-07
- **Verdict**: **Ready for owner acceptance**
- **Branch**: `codex/day7-integrated-acceptance`
- **Base SHA (`origin/master`)**: `48e864c2749b2c75c444adf97c6c4c43ada3d6aa`
- **QA Environment**: Isolated local Supabase stack `day7-integrated-qa` (`http://127.0.0.1:56601`, DB `127.0.0.1:56602`, 402 migrations applied cleanly)
- **Production Observation (Read-Only)**: `piuiiwcjnfvjwyewczuz` has all migrations applied through `20261206212946_lab_supplier_directed_payments.sql` (1 new additive migration `20261207154500_fix_reconcile_lab_payments_closed_month_skip.sql` pending on `codex/day7-integrated-acceptance`).
- **Backlog Reference**: `docs/ORCA_ERP_Implementation_Backlog_AR_2026-10-31.md` (git blob `00c4db81`, "English Consolidated ERP Implementation Plan — One-Week Target — 1 November 2026", Sections F, G, H).

## 1. Automated Verification Summary

| Gate | Result | Exact Counts | Notes |
|---|---|---|---|
| `npm run typecheck` | **PASS** | 0 errors | `tsc --noEmit` |
| `npm run build` | **PASS** | 139 PWA precache entries | `tsc -b && vite build` (with `.env.local` pointing to QA) |
| `npm run test:unit` (Vitest) | **PASS** | **92/92 files, 736/736 tests passed** | Clean run |
| `supabase test db` (pgTAP) | **PASS** | **90/90 files, 1,838/1,838 tests passed** | Clean QA reset including `20261207154500` |

## 2. Fixes Applied (Preserving All Post-Day-6 Work)
1. **Owner Decision (2026-12-07) & Additive Migration `supabase/migrations/20261207154500_fix_reconcile_lab_payments_closed_month_skip.sql`**:
   - **Owner Decision**: Closing a lab month (`lab_month_locked`) locks the agreed amount due (preventing cost edits, supplier moves, and obligation reversals), NOT payment settlement. Both automatic FIFO (`reconcile_lab_payments`) and directed supplier payments (`preview_lab_supplier_payment`) must allocate oldest-first even when a lab month is closed (while still respecting `accounting_closed_months`).
   - Preserves 100% of `20261206212946_lab_supplier_directed_payments.sql` and updates `lock_lab_allocation_month`, `preview_lab_supplier_payment`, and `reconcile_lab_payments` accordingly.
2. **Test Fixture & Owner-Decision Alignment**:
   - `supabase/tests/database/order_workflow_atomicity.test.sql`: Added `actual_delivery_date = CURRENT_DATE` on `WORKFLOW-PAYABLE-1` and `SET CONSTRAINTS ALL IMMEDIATE;` after `supplier_payment` insert.
   - `supabase/tests/database/lab_payment_reconciliation.test.sql`: Added `actual_delivery_date` on `final_delivered` fixture orders and updated tests 19–20 to assert oldest-first allocation on closed lab months.
   - `supabase/tests/database/cross_entity_allocation_guard.test.sql`: Updated tests 5–7 to assert oldest-first allocation across closed Sep and open Nov obligations.
   - `supabase/tests/database/lab_supplier_directed_payments.test.sql`: Updated tests 1–2 to assert general payments allocate oldest-first across closed November and December.

## 3. Scenario Matrix (A–E)

| Scenario | Scope | Evidence Source | Status |
|---|---|---|---|
| **A. External Lab Default** | `design_qc_control.enabled = false`; `D7-EXT-SPLIT` & `D7-EXT-FULL` create 0 `production_jobs` | Isolated QA (`day7-qa-verify.ps1`), `external_lab_production_guard.test.sql`, `design_qc.test.sql` | **PASS** |
| **B. Internal & Mixed Production** | Try-In vs final-only routing, Physical QC & bypass, Design QC switch & restore | Isolated QA pgTAP (`mixed_try_in_route_pilot`, `design_qc_*`, `coordinator_order_workflow`, `on_hold_retirement`) | **PASS** |
| **C. Shipping & Settlement** | Multi-order parcel, rate retention, XDents shortfall/zero, carrier AP/cash, Middle East / 10th of Ramadan / scooter / owner delivery, doctor shipping fee add/change/clear | Isolated QA pgTAP (`shipments_and_packaging`, `courier_monthly_statements`, `editable_doctor_shipping_fee`) | **PASS** |
| **D. Finance, Costs & Compatibility** | Obligations, unearned→earned AP, designer earnings, remake parity, partial payment, cutoffs, employee expenses, print cost, claims/accounting shared paths | Isolated QA pgTAP (`financial_obligations_integration`, `supplier_final_receipt_timing`, `costing_and_profitability`, `doctor_collection_fifo`, `unified_adjustments_obligations`, `cross_entity_allocation_guard`, `lab_payment_reconciliation`, `lab_supplier_directed_payments`) | **PASS** |
| **E. Portal, Files, Roles, Chat & Notifications** | Independent/center/child/deactivated roles, HTML/STL/PLY, RLS/storage, internal notes isolation, chat/notifications/dedup, daily summary cron (`0 * * * *` @ 23:00 `Africa/Cairo`) | Isolated QA pgTAP (`doctor_portal_*`, `doctor_chat`, `in_app_notifications`, `designer_workspace_privacy`, `deactivated_users_lockout`, `admin_daily_operations_summary`) | **PASS** (live Web Push unverified on QA) |

## 4. QA Rollback Rehearsal
- Toggled `public.set_design_qc_enabled(true, ...)` then `public.set_design_qc_enabled(false, ...)` on `day7-integrated-qa`.
- Confirmed `design_qc_control.enabled = false` restored and seeded QA orders (`D7-EXT-SPLIT`, `D7-EXT-FULL`) remained intact.

## 5. Release Manifest & Operational Gates
- **Pending Migration**: `20261207154500_fix_reconcile_lab_payments_closed_month_skip.sql` (apply after `20261206212946_lab_supplier_directed_payments.sql`).
- **Flags**: `design_qc_control.enabled = false` (paused), external lab is default order mode.
- **Separate Operational Gates**:
  - 14-day logistics pilot (`L04`–`L07`)
  - ~5-doctor portal pilot (`B19`/`E08`, `B20`/`E09`)
  - `Q07` staff training, `S05`/`P09` office/supplier readiness, `G02` operational Go/No-Go
  - Section H deferred items (`77`, `X01`–`X06`, historical Ready-obligation correction, bulk historical expense linking, external email/WhatsApp/push).
