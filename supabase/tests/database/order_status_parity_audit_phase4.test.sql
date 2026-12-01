-- Retired in Phase 6: parity audit views are frozen behind phase6_audit_archive
-- and orders.status has been dropped.
BEGIN;
SET search_path TO public, extensions;
SELECT plan(2);

SELECT has_view('public', 'workflow_v2_status_parity_gate', 'frozen historical parity gate view remains present');

SELECT ok(
    obj_description('public.workflow_v2_status_parity_gate'::regclass, 'pg_class')
        LIKE '%Frozen historical result%',
    'parity gate view is marked as frozen historical snapshot'
);

SELECT * FROM finish();
ROLLBACK;
