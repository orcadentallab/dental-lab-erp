# Lab claim reconciliation · Phase 4

Branch `feature/claims-phase4` starts at master `3e08466a`. The owner-supplied reconciliation plan defines this phase as explainable advice within the existing review, with cost and payment actions kept under owner control.

## Matching and advice

- The claims screen shows matching, differences, undecided lines, paid amount and true remaining balance together. Paid and remaining come from the existing monthly statement.
- Refresh ranks up to three candidates per line. A verified sheet reference and an internal order code carry the most weight. Patient, doctor, date, amount and service add independent evidence. The UI shows the score, confidence tier and contributing reasons. Close scores, competing lines, mismatched patients and different labs lower confidence. Enter the internal order code or doctor when the claim contains them. A match suggestion never saves a decision.
- The analysis flags suspected duplicates, a previously accepted matching service, missing orders, delivered lab orders without a plausible claim line, amount differences, abnormal prices, wrong lab or doctor, and redo/try-in work without a verified original. Shared candidates are warnings even when distinct stages may legitimately use the same order.
- History uses approved amounts from reviewed claims for the same lab, service and recorded unit count over the preceding twelve months. A median requires at least three accepted prices. The abnormal-price threshold is at least 35% and 50 EGP away from that median. Prior rejections are shown separately. These are hints for review.
- Selecting a candidate only preselects it in the existing decision editor. Dismissal and restoration are append-only audit events with actor, time, reason and a reference to the original dismissal. Each generation records the exact evidence snapshot. Identical refreshes return the existing generation. Only an administrator can generate, dismiss or restore. Existing claim decisions, month locks, orders and finance records are outside these actions.

## Rehearsal and scope

The [isolated restore test](../../scripts/rehearse-claims-phase4.sql) uses synthetic cases for high confidence, comparable history, duplicates, a price outlier, a wrong lab, a missing original and missing records in both directions. It verifies dismissal and restoration, refuses a non-admin, and repeats generation and reversal fifteen times with zero journal changes. The script compares fingerprints covering orders, transactions, allocations, payables and credits, plus the claim lines. Both fingerprints stay the same before and after suggestions, and no claim decision is written. All fixtures roll back.

Restore run fingerprints: finance and orders `320614e14f225bfe5728ffa58c8f86f4`, claim lines `741be93977a20ce6ea4aeaa0cbccb762`, replay audit `9e63ae9faf1605756ac90d2235b56ba3`. The mobile browser used a separate loopback QA API with synthetic records at 430 CSS pixels. It verified a high-confidence explanation, selecting without saving, reversible dismissal, and duplicate and unusual-price indicators. The phone screenshots contain no real cases.

The published base has a normal per-order review save and restore-only rehearsals for financial Apply. There is no live protected per-order financial endpoint in the feature's base. Phase 4 connects suggestions to the existing editor without adding a financial action. Enabling financial Apply remains separate from suggestion approval.
