# Per-order financial Apply

This branch starts at Phase 4 `e5aa23a5`. The decision editor now offers a read-only confirmation followed by a protected, single-order financial action. Phase 4 suggestions continue to open the editor without saving or applying a decision.

## Confirm, apply and reverse

1. Select the affected order, decision, amount and reason. The confirmation shows old and new lab and order costs, payable impact, existing allocations, and any excess held for review. The confirmation snapshot is revalidated under locks. Closed claim or accounting months block writes, as do changed obligations or conflicting active decisions.
2. Apply with a unique request key. A cost change preserves the designer component and uses the existing canonical order and payable sync. Rejection cost goes on the original rejected or redo order. The replacement is unchanged. A try-in uses an existing dedicated order when selected, or creates one separately keyed component and payable. The zero/reject action confirms a zero claim line while preserving any shared order cost. An explicitly priced order adjustment to zero uses the cost action.
3. The transaction records the decision, lab, order, before and after states, linked payables, actor, reason and time. The UI reports both the new order payable remainder and the claim balance. A linked payment amount stays fixed. The existing same-lab transfer tool remains the route to direct funds between orders. Excess from a cost change is held out of FIFO in the existing review status until deliberately resolved.
4. One-tap Reverse posts a linked compensation, using an optional note or the default audited reason. It checks the last decision, original order and active allocations, restores eligible costs and allocation amounts within the same order, and refuses later activity that would change the outcome. The reversal keeps the audit history and preserves the payment transaction.

The added migration guards native sync only during the private transaction for the affected order, supplier and payable type. Designer and doctor payables are outside that guard's mutation scope. The function definitions normalize CRLF during installation and fail closed if the expected sync anchors are absent. A production rollback should remove access to the new RPCs in a forward migration and preserve posted decisions and audit history.

## Rehearsal

The [restore acceptance script](../../scripts/rehearse-claims-apply.sql) covers seven cases: claim-cost acceptance, paid reduction, original-order rejection settlement, separate try-in component, zero claim line, dedicated try-in order, and explicitly reducing a paid order's cost to zero. It checks administrator access, stale confirmation, month-close refusal, and an unchanged expense and replacement. It replays every Apply and Reverse fifteen times. Each successful reversal must reproduce the original effective state, including the amounts allocated from each expense. Physical record IDs and timestamps can differ because reversal posts new linked history.

| Protected records | Restore rows | Matching full fingerprint before and after fixture rollback |
|---|---:|---|
| Orders | 1,368 | `44be876ad7d40d7b84dbf9ba7d1f1330` |
| Transactions | 1,452 | `c42914d2ffe2f486ac7c78913fc8176f` |
| Payables and receivables | 3,544 | `ff1eadbed96e0e482802a2119b3ef47d` |
| Allocations | 2,880 | `2ab8a498499eda0e20e9f6964349e30e` |
| Credits | 120 | `cd094868e620b40e0b4079832d541b89` |

The phone walkthrough at 430 CSS pixels uses synthetic data on loopback QA. Preview left the 100 EGP order in place. Confirmation changed the cost to 80 and offered one-tap Reverse, which restored the cost to 100. No production database or deployment was accessed.
