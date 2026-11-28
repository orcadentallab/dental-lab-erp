# External-Lab Production Guard Verification & Handoff (2026-11-28)

## Scope & Root Cause
- **Branch**: `fix/external-lab-production-guard` (based on `origin/master` `984a89c80740d7985b8ad4865ea9f887ad5eeffc`)
- **Database Migration**: `supabase/migrations/20261128185500_external_lab_production_guard.sql` (additive only; no existing data modified or deleted).
- **Guard Key Field**: `orders.supplier_id IS NOT NULL` (set at creation when external execution mode is chosen in `OrderForm.tsx`). Explicit reviewed internal routes (`ba100000-0000-4000-8000-000000000001`, `ba500000-0000-4000-8000-000000000001`, `ba500000-0000-4000-8000-000000000002`) continue to work normally.
- **Root Cause**: Migration `20261011020000_fix_production_sync_route_record_alias.sql` fixed the `r` → `v_route` PL/pgSQL alias bug in `public.sync_production_from_order(uuid)`. Previously, the runtime error rolled back `production_jobs` / `production_stage_runs` creation inside `trg_sync_production_from_order()`. Once fixed, external-lab orders (`supplier_id IS NOT NULL`) began materializing internal production jobs and stage runs because neither `sync_production_from_order` nor `materialize_job_from_route` checked `supplier_id IS NOT NULL`.

## Changes
1. **Database Guard (`supabase/migrations/20261128185500_external_lab_production_guard.sql`)**:
   - `CREATE OR REPLACE FUNCTION public.sync_production_from_order(uuid)` returns `NULL` immediately when `o.supplier_id IS NOT NULL` (no job creation, no stage runs, no advancement).
   - `CREATE OR REPLACE FUNCTION public.materialize_job_from_route(...)` returns `NULL` when `v_order.supplier_id IS NOT NULL` outside explicit reviewed internal routes.
2. **Production UI & Counters Exclusion (`src/services/supabase/production.ts`)**:
   - Added `isExternalLabOrder(order, routeId)` and applied it in `getOpenStageRuns`, `getOpenDoctorWaits`, and `getSentExternalCaseIds` so `ProductionBoard`, `MyTasks`, `ExternalWorkOrders`, and `useNavBadges` exclude external-lab orders completely.
   - Left `Orders` action buttons, labels, and `src/constants/workflowTransitions.ts` untouched.
3. **Read-Only Audit Script (`scripts/list-external-lab-production-jobs.sql`)**:
   - Lists external-lab orders (`supplier_id IS NOT NULL`, excluding explicit reviewed routes) that received internal `production_jobs` since `2026-11-28 12:50:00+00` with job and stage run counts.
4. **Tests**:
   - `supabase/tests/database/external_lab_production_guard.test.sql`: pgTAP test verifying external-lab orders create 0 jobs/stage runs on insert and status updates, while internal-lab orders (`supplier_id IS NULL`) still create and complete jobs.
   - `tests/unit/external-lab-production-exclusion.test.ts`: Vitest test verifying `isExternalLabOrder`, `getOpenStageRuns`, `getMyTasks`, `getOpenDoctorWaits`, and `getSentExternalCaseIds`.

## Verification
- **Typecheck**: `npm run typecheck` — passed (0 errors).
- **Build**: `npm run build` (`tsc -b && vite build`) — passed.
- **Unit Tests**: `npm test` (Vitest) — **78 files, 640 tests passed** (including `external-lab-production-exclusion.test.ts`, 4 tests).
- **Database Tests**: `supabase test db supabase/tests/database --local` (pgTAP on clean QA reset) — **76 files, 1,524 tests passed** (including `external_lab_production_guard.test.sql`).

## Owner Release Steps (Not Yet Applied to Production)
1. Rehearse `20261128185500_external_lab_production_guard.sql` on a restored production copy.
2. Take a production database backup.
3. Run `scripts/list-external-lab-production-jobs.sql` (read-only) on production to review any external-lab orders that entered internal production since `2026-11-28 12:50 UTC` and decide cleanup separately.
4. Apply migration `20261128185500_external_lab_production_guard.sql` to production and run read-only verification.
5. Merge `fix/external-lab-production-guard` into `master` and deploy frontend.
