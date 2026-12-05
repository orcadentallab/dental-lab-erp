param (
    [Parameter(Mandatory)][string]$Container,
    [Parameter(Mandatory)][ValidatePattern('^unify_[a-z0-9_]+$')][string]$CloneDatabase,
    [string]$DatabaseUser = 'supabase_admin'
)

$ErrorActionPreference = 'Stop'
$migration = Get-ChildItem (Join-Path $PSScriptRoot '../supabase/migrations/20261205020100_*.sql')
$backfill = Get-Content $migration.FullName -Raw
$psql = @('exec', '-i', $Container, 'psql', '-XqAt', '-U', $DatabaseUser, '-d', $CloneDatabase, '-v', 'ON_ERROR_STOP=1')

function Get-LedgerFingerprint {
    @'
SELECT md5(concat_ws('|',
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.adjustments r),
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.financial_obligations r),
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.account_credits r),
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.adjustment_obligation_applications r),
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.payment_allocations r),
    (SELECT md5(string_agg(to_jsonb(r)::text, '' ORDER BY id)) FROM public.allocation_events r)
));
'@ | & docker @psql
    if ($LASTEXITCODE) { throw 'Could not fingerprint the clone ledger.' }
}

$first = $backfill | & docker @psql 2>&1
if ($LASTEXITCODE -or ($first -join "`n") -notmatch 'Verified historical backfill') {
    throw "Backfill failed: $first"
}
$first | Out-Host
$firstFingerprint = Get-LedgerFingerprint
$second = $backfill | & docker @psql 2>&1
if ($LASTEXITCODE -or ($second -join "`n") -notmatch 'Verified historical backfill \(replay=t\)') {
    throw "Backfill replay failed: $second"
}
$second | Out-Host
if ((Get-LedgerFingerprint) -ne $firstFingerprint) { throw 'The second run changed the ledger.' }

# Negative cases are injected into the same transaction as the migration so
# ON_ERROR_STOP disconnects and rolls back both the fixture edit and the migration.
$fixtureId = '1d4ed38c-60ce-43d2-a786-5b1ba7e9295f'
$mutations = @(
    "UPDATE public.adjustments SET reason = reason || ' changed' WHERE id = '$fixtureId';",
    "DELETE FROM public.adjustments WHERE id = '$fixtureId';"
)
foreach ($mutation in $mutations) {
    $invalidBackfill = $backfill.Replace('DO $$', @"
SET LOCAL session_replication_role = replica;
$mutation
SET LOCAL session_replication_role = origin;
DO `$`$
"@)
    $failure = $invalidBackfill | & docker @psql 2>&1
    if (-not $LASTEXITCODE -or ($failure -join "`n") -notmatch 'Historical adjustment input is missing or changed') {
        throw "Expected input drift to abort the migration: $failure"
    }
    if ((Get-LedgerFingerprint) -ne $firstFingerprint) { throw 'A failed run changed the ledger.' }
}

Write-Output 'Replay was read-only. Both invalid input cases aborted and left the ledger unchanged.'
