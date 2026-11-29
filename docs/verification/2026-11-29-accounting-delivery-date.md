# Accounting delivery date rehearsal · 29 November 2026

Production was read only. The production records confirmed these amounts and Cairo dates:

| Try-in order | Original order | Accounting date | Dr.M payable |
| --- | --- | --- | ---: |
| 2035-261129-541 | 1517-261005-518 | 2026-10-23 | EGP 50 |
| 2035-261129-542 | 1517-261013-519 | 2026-10-17 | EGP 100 |

The isolated restore predated the two try-ins. The rehearsal loaded their order snapshots into a transaction, set the overrides, and used the existing final-delivery RPC with simulated November delivery times. The October review query returned both orders. The billing trigger created two active supplier payables and zero doctor receivables. Replaying both actions created zero additional payables or date audit entries. Clearing the overrides created two reversal audits and restored both obligation dates to November. The transaction rolled back.

| October Dr.M order-payable fingerprint | Count | Gross EGP | MD5 |
| --- | ---: | ---: | --- |
| Before | 7 | 6,240 | 7d598ffd69670aace236cf2ed14a7989 |
| After | 9 | 6,390 | 23042b762a45ace39b15c71ad9251fb4 |

The after fingerprint includes generated obligation IDs. The stable fingerprint over the two case IDs, billing dates and gross amounts is `9208f17e34b4f756eafcd5ac7ce3bcf2`.

The existing claim workflow has draft, in-review and reviewed states. Finance closeout uses the new `accounting_closed_months` registry. Record existing accounting closes in the registry before enabling the override in production. The override refuses changes into or out of a registered closed month. The rehearsal verified closed-month and non-admin refusal.

Production requires the owner's «نفذ», a successful encrypted AG backup, and confirmation that October is open. The try-in snapshots had no recorded delivery or payable. Confirm delivery before using the normal final-delivery action to accrue the two amounts. Verify the two October review rows, one active Dr.M payable per order and zero doctor receivables.

The UI rehearsal used order 2035-261129-541 on a dedicated copy of the isolated restore. Chrome verified the required reason, the badge after save, the visible audit entry, the actual representative editor without the override field, the localized closed-month refusal, and the confirmed reversal with a second audit entry. The representative was assigned to the order in the isolated copy for the role check. The five annotated PNGs were captured at a mobile viewport width of 430 CSS pixels at 2× resolution. The first PNG pairs two native-scale crops of the editor and its open calendar.

The delivery-first revision requires final delivery before editing the accounting date in the order editor or through the RPC. In the isolated restore, the updated migration refused the undelivered order. After recording its November delivery, the override moved its single EGP 50 payable to October and preserved the recorded delivery date. Reversal moved that same payable back to November. Both changes were audited and the transaction rolled back. The earlier screenshots predate the delivery-first restriction.
