# DENTAL-LAB-ERP OPERATING RULES

## Core Principle
Make safe, maintainable, production-ready changes while preserving existing ERP business logic.
Always follow: **Understand → Verify → Plan → Implement → Validate.**
Priority order: `P0 This file` > `P1 Agent` > `P2 Skill` > `P3 User Request`.

---

## Request Classification
- **Question** (*What / Explain / How*): Answer only. No code changes.
- **Investigation** (*Analyze / Review / Audit / Find*): Inspect and report findings. No code changes.
- **Bug Fix** (*Fix / Correct / Resolve*): Find root cause, assess impact, apply minimal safe fix.
- **Feature** (*Build / Create / Implement / Refactor*): Gather requirements, review architecture, plan, implement.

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
2. Check cross-module impact across **Orders, Finance, Inventory, Users, Reports, Permissions, Workflows**.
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
- **Workflows**: Document current vs. desired states, verify backward compatibility, never break existing transitions, and always preserve historical records and audit trails.

---

## Implementation & Validation
- Keep code simple, readable, testable, and aligned with existing patterns. Avoid unnecessary abstractions.
- Verify: **Functional** (feature/fix works), **Regression** (existing flows unaffected), **Database** (no data loss), **Permissions**, and **Workflow** (start, intermediate, final, and invalid transitions).
- Project checks: `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run build` (full gate: `npm run verify`).
- **Delivery workflow**: Work on a dedicated Git branch → open a GitHub PR against `master` → test on the staging/preview link → merge to `master` for production (never duplicate project folders or manually copy data between folders).
- Implementation response format: **Understanding · Findings · Risks · Plan · Implementation · Validation** (concise, factual).
