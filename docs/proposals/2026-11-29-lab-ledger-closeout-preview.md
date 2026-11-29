# Production ledger closeout preview · October 2026

29 November 2026. Production was queried with SELECT only. The owner confirms that the three October claims were fully paid. November claims remain open. Internal obligation dates can differ from the month on the supplier invoice.

| Lab | Cases | Claimed | Differences | Accepted | October expenses | Claim balance |
|---|---:|---:|---:|---:|---:|---:|
| Harmony | 27 | 33,520 | 2,475 | 31,045 | 10,000 + 10,000 + 11,045 | 0 |
| Dr.M | 8 | 5,910 | 0 | 5,910 | 5,910 | 0 |
| ALLSTARS | 4, including a zero-price modification | 2,860 | 0 | 2,860 | 2,860 | 0 |

| Lab | Non-void payables through Oct 31 | Allocated | Open | Matched open | Unmatched open | Pending next claim by trigger-date proxy |
|---|---:|---:|---:|---:|---:|---:|
| Harmony | 117,565 | 117,565 | 0 | 0 | 0 | 0 |
| Dr.M | 253,535 | 249,745 | 3,790 | 3,790 | 0 | 0 |
| ALLSTARS | 754,437 | 747,450 | 6,987 | 2,620 | 4,367 | 0 |

The ledger scope is external-lab payables with internal trigger dates through 31 October. Amounts allocated are lifetime active allocations as observed today. No approved supplier expense with positive unallocated funds was found through November in the expense scan. Misallocated amounts still require reconciliation. The private report records order and expense identifiers and destinations. None belong in Git.

## Proposed treatment

- Harmony requires no old unmatched settlement under the ledger cutoff. The already-paid 14,400 zircon obligation and a separate 5,000 obligation with 4,320 allocated and 680 open require scope confirmation. Confirm the metal order and 680 disposition before any payable adjustment. The 11,045 expense includes 7,320 against November-dated obligations, including the 4,320 metal.
- Dr.M's 3,790 open is on four priced October claim orders. Use claim apply once expense coverage is mapped. The paid 960 obligation with an approved 480 claim amount needs a controlled 480 allocation adjustment. Verify the two try-ins and redo as independent work components before creating any payable.
- ALLSTARS has a provisional 4,367 compensating settlement across five unmatched obligations. Recompute it after the owner decides whether to preserve the September allocation of the 2,860 expense. Of the 2,620 matched-open amount, 300 is a priced October line and 2,320 is a full-case payable behind a zero-price modification, which needs its own scope decision. October-priced orders with November trigger dates stay in claim apply.

## Matching and the month-end exception

Use supplier plus stable order ID or verified external sheet reference and work component. Normalized patient name, service, teeth, units and date support a candidate when the exact reference is absent. Require corroboration and manual confirmation for name-only, ambiguous, cross-lab, repeat and redo matches. Never consume the same work twice. Track the supplier invoice date independently from expense date and obligation date.

The configurable default is the last 10 calendar days, inclusive. October 2026 uses **October 22–31**. Unmatched source invoices in that window become **Pending next claim**. Internal trigger dates are only a proxy for this preview because unmatched supplier invoice dates were unavailable. Keep uncertain dates on hold until verified. On the next claim upload, search the pending items by order and patient, using the same supplier and work checks. Resolve confirmed matches against that claim. After the next claim is reviewed, surface unresolved items as **Unclaimed — decision required**.

On the claims screen show pending item count and amount, source date and its provenance, order, patient, and proposed next-claim matches. Monthly summary shows cases, claimed, differences, accepted, actual linked payments and expense IDs, claim balance, and pending-next-claim amounts separately from historic settlement candidates.

## Settlement, repeat runs and reversal

Apply matched work through the claim first. Only validated residual unmatched balances outside the cutoff can receive a visible noncash compensating entry, per obligation and grouped per lab. Include the source obligation, before/after outstanding balance, period, reason, actor, evidence and batch ID. Preserve original expenses and payment history. Never use this to write off an unexplained allocation mismatch.

Freeze the plan hash and lock the claim, obligation and expense rows. Recompute each residual, validate expected values and closed periods, and post once in an atomic transaction. Unique effect keys cover the claim revision, obligation or payable component, and effect type. An identical rerun returns its existing journal. A changed plan needs separate approval. Reverse with a linked, unique compensating batch and current-state checks. If later allocations prevent restoring the original balances, hold the reversal for a revised plan.

Owner decisions remain on September allocation, Harmony metal and the remaining 680, the Dr.M allocation correction, the ALLSTARS zero-price case, and the final list of dated settlement candidates. Wait for **نفذ** against the approved plan.
