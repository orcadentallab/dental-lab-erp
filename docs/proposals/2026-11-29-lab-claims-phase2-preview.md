# October lab claims · Phase 2 preview

29 November 2026. This is a read-only review of local QA and the existing private November snapshots. Master was fetched and merged at `8d006f87`. The branch retains claims migration `20261128193100`. Doctor-chat migration `20261128193000` is on its separate review branch. The running QA migration history reaches `20261128151319` and the claims schema was installed separately in the earlier Phase 1 QA run. This preview did not apply a migration.

| Lab | Priced cases | Claim | Differences | Accepted | Payments attributed to October | Balance after linking |
|---|---:|---:|---:|---:|---:|---:|
| Harmony | 27 | 33,520 | 2,475 | 31,045 | 20,000 | 11,045 |
| Dr.M | 8 | 5,910 | 0 | 5,910 | 5,910 | 0 |
| Allstars | 3 | 2,860 | 0 | 2,860 | 2,860 | 0 |

Case counts use distinct historical order references on priced lines. Allstars also has a fourth order on a zero-price modification. Harmony's metal is a separate price component for the same source case. The three claims have zero live order links and no supplier transactions in local QA. Historical references are present in the saved order snapshot. Their current production availability is unverified. Harmony is marked reviewed in QA. Dr.M and Allstars totals came from the completed review outside QA.

## Preview and unresolved checks

- **Allstars.** Reuse the 2,860 expense already approved on 10 November. Snapshot allocations go to September. The October plan proposes 300, 640 and 1,920 on the three priced lines. Verify existing September coverage before releasing allocations. The zero-price line leaves the original full-case obligation outside this allocation.
- **Dr.M.** Correct the explicitly reviewed 960 lab cost to 480 and reconcile the 480 over-allocation. Handle the 50 and 100 try-ins as separate Dr.M components with Harmony's final work preserved. Validate the 960 redo payable separately. The 22 November 5,910 expense was fully allocated at the time of the historical review. Resolve its transaction ID and the existing allocation destinations.
- **Harmony.** Preserve the seven accepted differences and distinguish rejection from a void line on the source document. Verify the 9,600 zircon and 4,320 metal components against the combined, historically paid obligation before posting any delta. Check current amounts and old allocations on every cost adjustment. One October 10,000 expense is documented. Identify the other 10,000 expense by transaction ID. The 20 October 10,000 and 2 November 5,240 are September settlement.
- **Release condition.** Review current target orders, supplier ownership, existing obligations and expense allocations, plus the effect on any closed period. Hold any line with an absent or ambiguous order, unresolved component, or incomplete accounting evidence. No financial write is executable against this QA data.

## Design for execution and reversal

1. Generate an immutable plan from the exact claim and decision IDs, audited source amounts, target orders, applicable components, obligations and expense allocation state. Store a canonical plan hash. Include before and after values and the reasons. Require the owner to approve that specific revision. A changed source or comparison value invalidates it and requires a fresh preview.
2. In one database transaction, lock the claim, target order, payable components and existing expenses in deterministic order. Recheck scope, revision, same-supplier allocation, current outstanding amounts and closed-period constraints. Guard each update with its expected before value. A failed precondition rolls back the batch.
3. Use a database unique execution key on `(claim_id, plan_hash)` and a stable payable component key on `(order_id, supplier_id, work_identity)`. Assign the work identity independently of the review revision so the same work cannot be posted by a later review or another claim. A future revision must explicitly supersede the previous one and post only its delta. Allocation effects use unique keys derived from the execution, expense, payable component and operation. Record every original and resulting effect in a batch journal in the same transaction. A committed identical request returns the existing journal result without issuing writes.
4. Reverse through a new authorized transaction referencing the original batch, with a unique reversal key and fresh precondition checks. Reverse only the batch's own effects, restore eligible allocation portions to their original obligations, and compensate for posted adjustments with linked reversing entries. Leave the expense and original audit entries in place. If later settlements or a closed period block restoration, stop and require a separately approved compensating plan. Replaying the same reversal returns the already-recorded result.

The records and constraints in this design are proposed. The committed material is documentation for a dry run. Execution awaits the owner's explicit **execute** and resolution of the listed holds.
