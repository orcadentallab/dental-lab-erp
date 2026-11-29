# October cost-only rehearsal

Master verified at `8d006f87`. Owner approval covers building and rehearsing the cost-only plan. Production execution awaits **نفذ** after the fresh restore result.

| Lab | Explicit cost correction candidate | Lab cost | Order cost | Reason |
|---|---|---:|---:|---|
| Harmony | 2023-260902-505 | 940 → 800 | 940 → 800 | Saved instruction to correct our cost |
| Dr.M | 0 candidates | — | — | Explicit 960 → 480 correction excluded by owner |
| ALLSTARS | 0 candidates | — | — | Priced lines match. Zero-price modification excluded by owner |

Candidate total is one order and −140 EGP. Other negotiated or rejected claim amounts establish what the claim accepts. They require separate approval and component evidence to change the order's cost. Dr.M try-ins and redo involve new payable components outside this batch.

Owner holds include Harmony's metal order with 680 open and the paid zircon conflict, the Dr.M 960 paid liability behind the 480 line, and the ALLSTARS 2,320 obligation behind a zero-price modification.

The [rehearsal script](../../scripts/rehearse-october-2026-cost-only.sql) runs only on an explicitly named isolated restore. It locks the exact order and financial relations, validates old values, updates one order, and checks fingerprints of protected relations before committing. Existing triggers remain active. If the correction changes an obligation, allocation, transaction or balance, the rehearsal rolls back and reports the relation. This gate enforces the requested unchanged-balance test, even for side effects normally caused by cost updates.

The private rehearsal journal stores a canonical manifest hash under a unique key in the same transaction. A replay returns zero updates. Future production execution requires an authorized durable journal and a separately approved reversal batch. The reversal must reference the original key, check that the order still has the expected new values, and fail if financial side effects exceed its approved scope.

The synthetic SQL smoke test changed one synthetic order and replayed with zero changes. AG's isolated restore of `prod_schema_20261129_1131.sql` + `prod_data_20261129_1132.sql` (with `auth` and `storage` schemas, no extra migrations applied) is now running in container `claims-cost-rehearsal` on `127.0.0.1:56922` (database `postgres`; credentials read from local env). Verified counts on the restored database: `orders` = 1368 (1355 active, 13 soft-deleted), `doctors` = 196, `financial_obligations` = 3535. Synthetic results do not establish production trigger behavior. Keep the backup and operation evidence outside Git.

## Fresh restore result

The guard rolled back the one-order 940 → 800 correction after detecting a change to account credits. A rollback-only probe showed that the triggers would void the current paid 940 payable, generate a paid 800 replacement and reverse and transfer the original allocations. The remaining 140 becomes a correction credit that is immediately applied to the excluded Harmony metal order. Five allocation rows would be inserted or changed. The probe was rolled back. The order remains at 940 / 940, its payable remains fully allocated at 940, and the transaction, obligation, allocation and cashbox row counts and hashes match baseline. A committed replay test is inapplicable because the guarded run committed no batch.
