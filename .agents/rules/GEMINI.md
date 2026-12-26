# DENTAL-LAB-ERP OPERATING RULES

## Core Principle
Make safe, maintainable, production-ready changes while preserving existing ERP business logic.
Always follow: **Understand → Verify → Plan → Implement → Validate.** Never skip steps.
Priority order: `P0 This file` > `P1 Agent` > `P2 Skill` > `P3 User Request`.

---

## Request Classification
- **Question** (*What / Explain / How*): Answer only. No code changes.
- **Investigation** (*Analyze / Review / Audit / Find*): Inspect first, report findings. No code changes.
- **Bug Fix** (*Fix / Correct / Resolve*): Find root cause → assess impact → minimal safe fix.
- **Feature** (*Build / Create / Implement / Refactor*): Gather requirements → review architecture → plan → implement.

---

## Cloud-First Delivery & Deployment Workflow
- **GitHub is the source of truth** (`master` is protected). Never push directly to `master`, never copy files manually between folders/worktrees, and do not use legacy `CLICK_TO_DEPLOY*.bat` or `LOCAL PREVIEW*.bat` scripts unless explicitly asked.
- **Branch & PR**: Always work on a dedicated branch (`feat/...`, `fix/...`, `chore/...`), commit, push (`git push -u origin <branch>`), and open a Pull Request targeting `master` (`gh pr create --base master`).
- **Verification**: `PR Quality Checks` (GitHub Actions: `typecheck`, changed-file `eslint`, `unit tests`, `build`) and `Vercel Preview` (pointing to **Orca Staging**) run automatically on every PR.
- **SQL Migrations**:
  - Test migrations on **Orca Staging** before merge: `gh workflow run supabase-migrations.yml --ref <branch> -f target_env=staging`.
  - **Production** migrations run automatically via GitHub Actions on merge to `master` (`supabase db push --remote --include-all --yes`).
- **Secrets Safety**: Never commit secrets, DB passwords, or `service_role` keys; never connect Preview/Staging to Production Supabase.

---

## Antigravity Operating Habits
- **One skill per phase** — don't load overlapping skills at once:
  - Planning: `plan-writing` (use `/grill-me` first for complex or protected ERP changes)
  - Implementation: `react-best-practices`, `tailwind-patterns`, `database-design`, or `supabase-postgres-best-practices`
  - Debugging: `systematic-debugging`
  - Verification: `verification-loop` or `e2e-testing`
- **Model & delegation discipline**: Plan complex/protected work thoroughly before editing; delegate independent read-only research, code review, DB review, or E2E checks to focused subagents in parallel.
- **Agent routing**: State `Applying expertise: [backend-specialist | frontend-specialist | security-auditor | debugger | orchestrator]` before implementation.

---

## Mandatory Discovery & Change Size
Before writing code:
1. Search existing code first — reuse or extend; never duplicate logic or assume a field is unused.
2. Check cross-module impact across **Services, Database, UI, API, Orders, Finance, Inventory, Users, Reports, Permissions, Workflows**.
3. Estimate risk (`Low` / `Medium` / `High`):
   - **Small**: Implement directly.
   - **Medium**: State brief plan, then implement.
   - **Large**: Present full plan (Scope, Risks, Affected Files, Validation) before implementing.

---

## Protected ERP Business Logic
Protected areas: **Financial calculations, Doctor balances, Supplier balances, Inventory calculations, Order workflow, Production workflow, Payment workflow, Audit logs, Permissions, Reporting calculations.**

Before modifying any protected area, explicitly document:
1. Current behavior
2. Proposed change
3. Affected modules
4. Risks & rollback approach

---

## Database & Workflow Safety
- **Additive migrations only**: Never drop tables/columns, rename columns, or remove enums, statuses, or relationships unless explicitly approved.
- **Staging compatibility**: Never write production-only data assertions in migrations that would fail on Staging unless guarded.
- **Workflows**: Document current vs. desired states, verify backward compatibility, never break existing transitions, and always preserve historical records and audit trails.

---

## Implementation & Validation
- Keep code simple, readable, testable, and aligned with existing patterns. Avoid unnecessary abstractions.
- Verify: **Functional** (happy path & edge cases), **Regression** (existing flows unaffected), **Database** (no data loss), **Permissions**, and **Workflow** (start, intermediate, final, and invalid transitions).
- Local checks when needed: `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run build` (full gate: `npm run verify`).
- **Response style**: Concise and factual. For medium/large or protected-area changes, use **Understanding · Findings · Risks · Plan · Implementation · Validation**.
