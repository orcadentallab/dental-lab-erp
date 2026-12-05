# Adjustment obligations release runbook

Apply `20261205020000` and `20261205020100` in order after `20261205010100`. The second migration is specific to the approved production adjustment manifest.

## Before release

1. Rehearse on an isolated restore of the current production schema and data. Apply the prerequisites and the schema migration, then run `scripts/test-adjustment-backfill-replay.ps1` against the clone. Retain its output. Run the database suite, including `editable_doctor_shipping_fee.test.sql` and `closed_month_adjustment_policy.test.sql`.
2. Pause writes from ERP clients, imports, integrations and scheduled writers. Drain in-flight writes and verify that the ledger is quiescent.
3. Take a fresh backup while writes are paused. Record the snapshot timestamp, backup or PITR identifier, checksum for exported files, and restore target. Verify the backup by restoring it to an isolated database, checking the migration version and all 26 input rows, and rehearsing the migration there. Keep writes paused through validation or recovery.

Run the rehearsal from the repository root. Use a local Docker container and an isolated database whose name starts with `unify_`. The database user needs permission to inject transaction-local test faults.

```powershell
pwsh -NoProfile -File scripts/test-adjustment-backfill-replay.ps1 -Container <local-container> -CloneDatabase unify_release_check
```

## Expected diff

| Check | Approved result |
| --- | --- |
| Closed doctor order obligations | Exactly 15 net amounts decrease by 12,100 in total |
| Credits applied to new doctor adjustment obligations | 2,750 total, comprising 950 for خالد العامري and 1,800 for سالي |
| EZ Lab | One 7,390 obligation and one active 7,390 application from the approved payment |
| AB Lab | Existing 465 write-off represents the adjustment once |
| Doctor statements | All 17 manifest accounts reconcile to the ledger |
| Scope | Existing order changes are limited to the 15 listed IDs. Cash and credits move only between listed sources and manifest obligations. |

Capture the migration output and compare the before and after ledger snapshots with the expected diff. A second run on the clone must give identical ledger fingerprints. Verify that a doctor credit submitted for a closed month posts in the current open month and that ordinary cash FIFO can still collect old debt. Verify that month close rejects a reviewed claim with a cost mismatch.

## Abort and restore

Keep writes paused if the backup fails verification, a manifest input has drifted, a migration errors, an amount or row count differs, an unrelated row changes, or either smoke check fails. The backfill transaction rolls back on any assertion failure. If the schema migration committed or the resulting state differs from the pre-release state, restore the verified pre-release snapshot or PITR point. Check migration history and reconcile the pre-release ledger against the recorded backup before resuming writes. Record the failed assertion or discrepancy and the recovery outcome.
