# Confirm and apply one order decision

## Final owner ruling and October plan

The read-only October preview uses the [final owner list](../../src/lib/octoberOwnerCostPlan.ts). It contains the 11 Harmony decisions, 4 Dr.M decisions and zero ALLSTARS changes. Hasniya is READY at 14,400 → 13,920 on the same order. The earlier document split has no effect on this order decision. The four zero dispositions confirm the claim lines and do not overwrite historical order costs. The earlier Safaa transcription correction is outside this final order-cost manifest.

| Lab | Distinct orders in scope | Change in lab cost | Change in order cost | Change in payables |
|---|---:|---:|---:|---:|
| Harmony | 9 | −845 | −845 | +155 |
| Dr.M | 4 | −480 | −480 | +630 |
| ALLSTARS | 0 | 0 | 0 | 0 |

The owner resolved the Harmony redo at 400 lab cost and 500 order total. Designer cost stays 100, and the redo payable is 400. All fifteen decisions are READY. October remains a read-only summary in the application.

### Restored production rehearsal

Each decision was subsequently confirmed and committed in its own transaction in the isolated restore. The positive adjustments retained 1,200 and 600 allocated on their respective orders and left 250 and 125 open. The separate redo payables are 960 and 400. The two Dr.M try-ins created payables of 50 and 100 and left the Harmony final costs unchanged.

The restore-only executor [posts one decision](../../scripts/rehearse-october-instant-apply.sql). It uses the native correction transfer on the same order and holds excess credits in the existing review status. The original payment ID and allocation history remain traceable. The private transaction guard blocks FIFO while posting. Credits in review remain outside ordinary FIFO after the transaction. Three held credits totaled 1,100, and testing normal FIFO again left them unchanged. The scripts modify accounting functions only on the isolated restore and are not a production migration.

| Lab | Payables before → after | Allocated before → after | Open before → after | New held credit |
|---|---:|---:|---:|---:|
| Harmony | 150,535 → 150,690 | 124,885 → 124,265 | 25,650 → 26,425 | 620 |
| Dr.M | 254,235 → 254,865 | 249,745 → 249,265 | 4,490 → 5,600 | 480 |
| ALLSTARS | 758,637 → 758,637 | 747,450 → 747,450 | 11,187 → 11,187 | 0 |

Totals cover active lab payables across the restore, rather than assuming a trigger date equals the October claim. The fifteen decision effects give precisely the approved October deltas above. Journal replay returned zero updates for all fifteen. All fifteen [linked reversals](../../scripts/rehearse-october-instant-reversal.sql), followed by a second reversal request, passed in rollback-only tests and left the committed rehearsal intact.

Verified against the relevant tables from the original data dump:

| Protected rows | Count both times | Matching fingerprint |
|---|---:|---|
| Transactions and expenses | 1,452 | `c42914d2ffe2f486ac7c78913fc8176f` |
| Cashboxes | 5 | `6043419e7726aab69b1d064ea1382d38` |
| Orders outside priced actions | 1,359 | `4a494752d8b47b7a307dbb401fcfd550` |
| Obligations outside the external-lab action scope | 3,523 | `a630ded549b58652c155c58a69a7bb5b` |
| Allocations outside the external-lab action scope | 2,861 | `d05b31f50cddcbabe8b7878b14bdd56f` |

There were zero new automatic allocations and zero changes to designer cost fields. Two historical automatic allocations on a corrected order were reversed and transferred back to the same order. A comparison that hashed all historic automatic allocation rows incorrectly flagged those reversals. The final comparison checks out-of-scope rows and newly created automatic allocations separately.

### Try-in components and Dr.M ledger

Use a separately identified external-lab work component per order and supplier, with kind `try_in` and a stable source work ID. Store the amount, approved claim line, reason, actor and timestamp. Create or match one payable against that component within the same transaction. Use a unique key on (order, supplier, work ID), with revisions posting only a delta. Avoid keying by amount or month. This handles future try-ins and repeat claim imports without duplicating liabilities.

The Dr.M ledger shows two separate rows with the same original order references and reason **تراي إن فقط — الفاينال عند معمل آخر**, one for 50 and one for 100. Both are Dr.M October claim components and are eligible for allocation from the existing reviewed payment once the allocation plan is approved. Harmony's original supplier, cost and payable remain intact. The component contributes once to reporting for the full order cost across suppliers.

Production was read with SELECT only. The earlier rehearsal was limited to one of the two explicit **Correct our cost** records. Both have fully allocated payables. The owner has since confirmed the intended effect of the six **Agreed amount** records. Harmony has 11 original monetary or disposition records plus two confirmed QA source corrections or additions. Dr.M has four original monetary records, including two try-ins. The fourth ALLSTARS zero-price line is shown as a scope hold.

## Per-order confirmation workflow

1. When the reviewer chooses a line decision, preview only that order and work component. Show old and new lab and order costs, current payable and allocation, signed adjustment and any held credit. Explain zero, duplicate and no-op decisions. Keep the claims summary read-only. An unresolved decision blocks that order only.
2. Capture intent at review time as explicit actions. Examples include **Correct order cost**, **Accept claim only**, **Add try-in or redo component**, and **Exclude claim line**. For an allocated payable, show the original payable, paid amount, signed adjustment, and proposed credit or additional balance. Require the owner to choose the treatment in the preview. Preserve historical payment links. Use a linked adjustment to reflect the difference instead of overwriting a paid liability.
3. Confirm once against the order's frozen preview revision. In one transaction, lock the order and its affected work or payable, recheck the old amounts, write the correction and record the actor, time, reason and linked payable or credit. Authorize the owner on the server and derive the actor from authentication. The restore-only test actor is the local database session. The browser confirmation is not wired to a production write endpoint.
4. Use an immutable decision key and a stable work key for each try-in. A repeated confirm returns the recorded effect. A separately confirmed reversal has its own audit entry and a unique reference to the original decision. It restores eligible amounts within the same order, and blocks if later allocation activity makes the reversal unsafe.

Production data unchanged.
