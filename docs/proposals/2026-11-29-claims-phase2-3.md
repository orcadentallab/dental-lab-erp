# Lab claim reconciliation · Phases 2 and 3

Branch `feature/claims-phase2-3` starts at the AG-confirmed Phase 1 release `50edf73f78bd9960d06c191e66da077f3405a489`. This note implements the money and month phases of the owner's November 29 plan. All testing used local services. Production was not accessed.

## Phase 2 · money

- Register an expense in the existing finance screen, then link the approved same-lab supplier payment to one claim. The payment row and amount are preserved. A linked payment cannot be edited or relinked until its claim allocations are reversed or moved and the payment is unlinked.
- Attribute payment amounts to reviewed claim lines. The claim ledger tracks the linked payment and the signed line entries. A deliberate transfer between two matched orders also moves the named payment's real allocation between its existing lab payables. It locks and validates both payables, retains the original allocation reference and records the operator's reason. Source and destination must belong to the same lab. Ambiguous obligations or insufficient amounts block the action. A transfer does not open a new expense, create a credit or invoke FIFO.
- The UI shows claimed, accepted, paid, allocated and the signed difference between accepted and paid. At equality there is no synthetic remainder. Each action has a stable request key. Replays return the existing result, and a linked reversing entry reverses an eligible prior allocation or transfer.
- Payment attribution and an actual order allocation move are distinct actions. An initial attribution does not undo a historical order allocation. Existing payments and historic unapplied amounts are not backfilled automatically.

## Phase 3 · month

- An admin can close an eligible lab month with a reason. The close freezes a statement snapshot. Reopen requires the ID of the active close and appends a reversal with a reason. New claim decisions, edits and payment actions are blocked while closed. Manual accounting dates cannot move into or out of a lab's closed month. Existing global historical locks remain in effect.
- The standalone downloaded statement shows opening, claimed, accepted, decisions, payments, closing and separate old settlement entries. Opening uses earlier claim movements. Historic costs that were never on a claim remain in the old-obligation settlement list.
- The default is the last ten days of the month, so October starts carrying forward on October 22. It is configurable per lab. Classification uses the recorded accounting date on the obligation. The next claim suggests candidates by order reference or patient name, with the final link left to the reviewer.
- Old unmatched obligations are shown as one list. Confirmation posts explicit adjustments to that list and preserves original payments. A later reversal restores the signed amounts, subject to current allocation constraints. The late-window items remain outstanding.

## Verification and operational limits

The rollback-only SQL rehearsal ran on the designated production restore. Phase 2 moved 30 of a 100 paid amount without changing the payment, reported a true remainder of 30, refused cross-lab and non-admin attempts, then reversed the move. Phase 3 carried 25 dated October 23, settled and reversed 20 dated October 20, checked reopening and rejected writes during close. Each set was replayed 15 times with identical journal hashes.

The five restore fingerprints matched before and after the rollback-only test. Orders `44be876ad7d40d7b84dbf9ba7d1f1330`, transactions `c42914d2ffe2f486ac7c78913fc8176f`, obligations `ff1eadbed96e0e482802a2119b3ef47d`, allocations `2ab8a498499eda0e20e9f6964349e30e`, cashboxes `6043419e7726aab69b1d064ea1382d38`.

Phone screenshots and close/reopen browser checks used a separate loopback QA API with the same migrations and a synthetic claim, because the restore is PostgreSQL only. Before release, verify target deployment and separately review historical opening and payment links. No historical claim, expense, month or settlement receives an automatic backfill. Reversal of a real action remains a business event rather than deleting the history.
