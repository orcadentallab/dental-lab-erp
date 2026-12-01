-- Phase 6 step 3: freeze historical parity/backfill views behind a private archive schema.
-- These are frozen historical snapshots, not live rollout gates.
CREATE SCHEMA IF NOT EXISTS phase6_audit_archive;
REVOKE ALL ON SCHEMA phase6_audit_archive FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS phase6_audit_archive.parity AS TABLE public.workflow_v2_status_parity_audit;
CREATE TABLE IF NOT EXISTS phase6_audit_archive.backfill AS TABLE public.workflow_v2_backfill_dry_run;
CREATE TABLE IF NOT EXISTS phase6_audit_archive.backfill_review AS TABLE public.workflow_v2_backfill_effective_review;
CREATE TABLE IF NOT EXISTS phase6_audit_archive.parity_review AS TABLE public.workflow_v2_status_parity_review;
CREATE TABLE IF NOT EXISTS phase6_audit_archive.parity_gate AS TABLE public.workflow_v2_status_parity_gate;
REVOKE ALL ON ALL TABLES IN SCHEMA phase6_audit_archive FROM PUBLIC, anon, authenticated;
DROP VIEW IF EXISTS public.workflow_v2_status_parity_gate RESTRICT;
DROP VIEW IF EXISTS public.workflow_v2_status_parity_review RESTRICT;
DROP VIEW IF EXISTS public.workflow_v2_status_parity_audit RESTRICT;
DROP VIEW IF EXISTS public.workflow_v2_backfill_effective_review RESTRICT;
DROP VIEW IF EXISTS public.workflow_v2_backfill_dry_run RESTRICT;
-- Keep the old contracts explicitly frozen; these are not readiness signals.
CREATE OR REPLACE VIEW public.workflow_v2_backfill_dry_run AS SELECT * FROM phase6_audit_archive.backfill;
CREATE OR REPLACE VIEW public.workflow_v2_backfill_effective_review AS SELECT * FROM phase6_audit_archive.backfill_review;
CREATE OR REPLACE VIEW public.workflow_v2_status_parity_audit AS SELECT * FROM phase6_audit_archive.parity;
CREATE OR REPLACE VIEW public.workflow_v2_status_parity_review AS SELECT * FROM phase6_audit_archive.parity_review;
CREATE OR REPLACE VIEW public.workflow_v2_status_parity_gate AS SELECT * FROM phase6_audit_archive.parity_gate;
REVOKE ALL ON public.workflow_v2_backfill_dry_run, public.workflow_v2_backfill_effective_review,
    public.workflow_v2_status_parity_audit, public.workflow_v2_status_parity_review,
    public.workflow_v2_status_parity_gate FROM PUBLIC, anon, authenticated;
COMMENT ON VIEW public.workflow_v2_status_parity_gate IS 'Frozen historical result; never use as a live rollout gate.';
