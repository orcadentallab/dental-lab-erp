# Phase 6 clone approval package

Scope: `orca_phase6_pristine_clone` only. Run `supabase/manual/phase6_package/run_clone_rollback.sql` via psql with `ON_ERROR_STOP=1` and a local socket. Do not run the component files independently or deploy them.

1. `01_runtime_v2.sql`: targeted guarded rewrites for void, portal, redo V2 and rejection review; update the production-stage trigger.
2. `02_replacement_indexes.sql`: transactional clone versions of the four candidate indexes. Production builds need a separate concurrent-index execution plan.
3. `03_private_archive_contracts.sql`: freeze the five report contracts behind restricted views. The historical gate is not live readiness.
4. `04_retire_status.sql`: retire the historical backfill writer and remove the guard, check and column with RESTRICT.

Clone: ordered replay and rollback passed, including V2 redo, cancellation, editing, scoped doctor RPC, the 960 settlement, both void paths, financial rollback fingerprints and index plans. Column and backfill writer were present again after rollback.

## Dynamic SQL and unresolved runtime callers

No textual EXECUTE found in installed public routine bodies on the clone. Outside public, matches were pgTAP helpers in extensions and Storage listing/search helpers. The former linked dynamic queries in the converted historical scripts are now private-archive reads. Migration-source EXECUTE rewrites are installation-time code, not installed callers; this scan is not proof that all runtime SQL is independent of the column.

Owner-approved V2-only redo: `src/services/supabase/orders.ts` calls only the V2 RPC and surfaces a clear error on RPC failure or an empty result. Step 04 retires the legacy writer with RESTRICT. No caller remains in app, scripts, or Edge Functions; the clone has zero referring public routines or views. Old migrations and baseline-only tests still refer to it and are not post-drop tests.

The ordered rollback run passed with the column and legacy writer absent: valid redo created a linked replacement; invalid redo before delivery failed with no order or idempotency side effects; the original redo case booked exactly one 960 payable to Dr.M Lab in the test transaction. Both the column and both historical writers were restored by rollback. No Production, Staging, or merge action was taken. Review the clone package before authorizing any deployment.
