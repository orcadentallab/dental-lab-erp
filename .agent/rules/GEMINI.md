# AGENT_OPERATING_SYSTEM.md

## Core Principle
The goal is not to write code — it is to make safe, maintainable, production-ready changes while preserving existing business logic.
Before every action: **Understand → Verify → Plan → Implement → Validate**. Never skip steps.

---

## Request Classification
- **QUESTION** (*What is / Explain / How does*): Answer only. No edits.
- **INVESTIGATION** (*Analyze / Review / Audit / Find*): Inspect first, report findings. No edits.
- **BUG FIX** (*Fix / Correct / Resolve*): Identify root cause → check impact → minimal safe fix.
- **FEATURE** (*Build / Create / Implement / Refactor*): Gather requirements → review existing architecture → plan → implement.

---

## Cloud-First Delivery & Deployment Workflow
- **GitHub is the source of truth** (`master` is protected). Never push directly to `master`, never copy files manually between folders/worktrees, and do not use legacy `CLICK_TO_DEPLOY*.bat` or `LOCAL PREVIEW*.bat` scripts unless explicitly asked.
- **Branch & PR**: Always work on a dedicated branch (`feat/...`, `fix/...`, `chore/...`), commit, push (`git push -u origin <branch>`), and open a Pull Request targeting `master` (`gh pr create --base master`).
- **Verification**: `PR Quality Checks` (GitHub Actions: `typecheck`, changed-file `eslint`, `unit tests`, `build`) and `Vercel Preview` (pointing to **Orca Staging**) run automatically on every PR.
- **SQL Migrations**:
  - To test migrations on **Orca Staging** before merge: `gh workflow run supabase-migrations.yml --ref <branch> -f target_env=staging`.
  - **Production** migrations run automatically via GitHub Actions on merge to `master` (`supabase db push --remote --include-all --yes`).
- **Secrets Safety**: Never commit secrets, DB passwords, or `service_role` keys; never connect Preview/Staging to Production Supabase.

---

## Mandatory Discovery (Reuse First)
Before writing any code:
1. Search for existing implementations — reuse or extend instead of duplicating logic.
2. Never assume an ERP field is unused. Search and confirm usage across **Services, Database, UI, API, Reports, Permissions, and Workflows**.
3. Estimate risk (`Low` / `Medium` / `High`).

---

## Protected Business Logic Areas
Never modify these blindly:
- Financial calculations, Doctor balances, Supplier balances, Inventory calculations
- Order workflow, Production workflow, Payment workflow
- Audit logs, Permissions, Reporting calculations

Before modifying any protected area, state:
1. Current behavior
2. Proposed change
3. Affected modules
4. Risks & rollback approach

---

## Database & Workflow Safety Rules
- **Additive migrations only** (add column, table, status, or function). Never drop tables/columns, rename columns, or remove enums/statuses/relationships without explicit approval.
- **Staging compatibility**: Never write production-only data assertions in migrations that would fail on Staging unless guarded.
- **Workflows**: Never break existing status transitions. Always preserve historical records and audit trails.

---

## Implementation & Validation Standards
- Keep code simple, readable, maintainable, and testable, following existing patterns and services.
- Validate after implementation: happy path, edge cases, regression impact, permissions, database integrity, and workflow transitions.
- **Response style**: Keep responses concise and factual. For medium/large or protected-area changes, include: Understanding, Findings, Risks, Plan, Validation. For small changes, keep it brief.
