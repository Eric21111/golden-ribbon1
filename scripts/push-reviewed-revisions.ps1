param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
$revisionRoot = Split-Path -Parent $PSScriptRoot
$revisionProject = 'uvxpjrzqtmaterczzvjo'
$approvedMigrations = @(
    '20261203090000_archive_products_with_stock.sql'
)
$revisionCli = Join-Path $revisionRoot 'node_modules/supabase/dist/supabase.js'
if (-not (Test-Path -LiteralPath $revisionCli)) { throw 'Install project dependencies before pushing migrations.' }

Push-Location -LiteralPath $revisionRoot
try {
    # Verify the pending list on every run; never include older unrelated files.
    # The CLI prints its migration list on stderr, so capture both streams (and do not let stderr abort the script).
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $preview = @(& node $revisionCli db push --project-ref $revisionProject --dry-run --skip-vault 2>&1 | ForEach-Object { "$_" })
        $previewExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($previewExit -ne 0) { $preview | ForEach-Object { Write-Host $_ }; throw 'Migration preview failed. Nothing was pushed.' }
    $preview | ForEach-Object { Write-Host $_ }
    $summaryLine = $preview | Where-Object { $_ -match '^\{.*"migrations".*\}$' } | Select-Object -Last 1
    if ($summaryLine) {
        # Older CLI: a JSON summary line.
        $summary = $summaryLine | ConvertFrom-Json
        $pending = @($summary.migrations)
        if (@($summary.seeds).Count -gt 0 -or @($summary.roles).Count -gt 0) {
            throw 'Unexpected seed or role changes. Nothing was pushed.'
        }
    } else {
        # Newer CLI: a "Would push these migrations:" list of file names.
        $text = ($preview | ForEach-Object { "$_" }) -join "`n"
        $pending = @([regex]::Matches($text, '\d{14}_[A-Za-z0-9_]+\.sql') | ForEach-Object { $_.Value } | Select-Object -Unique)
        if ($pending.Count -eq 0 -and $text -notmatch 'up to date') {
            throw 'Could not verify the pending migration list. Nothing was pushed.'
        }
        if ($text -match '(?i)seed|roles?\b.*would') {
            Write-Host 'Note: output mentions seed or roles; review it above before confirming.'
        }
    }
    if ($pending.Count -eq 0) {
        Write-Host 'No pending migrations. The database is already up to date.'
        return
    }
    if (@($pending | Where-Object { $_ -notin $approvedMigrations }).Count -gt 0) {
        throw "Unexpected migrations: $($pending -join ', '). Nothing was pushed."
    }
    if ($DryRun) {
        Write-Host 'Verified: only the reviewed archive-with-stock migration would be pushed.'
        return
    }
    # Keep the CLI confirmation visible. Do not use --include-all or --yes.
    & node $revisionCli db push --project-ref $revisionProject --skip-vault
    if ($LASTEXITCODE -ne 0) { throw 'Migration push did not finish successfully. Review the CLI output.' }
} finally {
    Pop-Location
}
