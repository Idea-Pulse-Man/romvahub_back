# romva backup, for a database in Supabase or on this VPS. Copied to C:\romva\backup.ps1 by
# romva-vps-setup.bat, romva-move-to-supabase.bat and romva-move-to-local.bat;
# the "romva backup" task runs it every night at 3 AM.
#
# Sunday (or no full backup yet): the whole database -> full-<UTC time>.dump (the newest 8 are kept).
# The other nights: only what changed -> changes-<UTC time>.jsonl.gz (yarn backup:changes).
# Restore: yarn backup:restore (see backend\scripts\restore-backup.ts).
# The database link is read from C:\romva\backend\.env each time, so a new password needs no change here.
# Upwork jobs: only when the Storage page's "Weekly backup" includes them (off by default).
# After each run this file updates itself from C:\romva\backend\deploy\windows\backup.ps1 (the newest code).
$Root = 'C:\romva'; $Backups = "$Root\backups"; $Log = "$Root\logs\backup.log"
$Node = '__NODE__'
New-Item -ItemType Directory -Force -Path $Backups, "$Root\logs" | Out-Null
function Log($t) { Add-Content $Log ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'), $t) }
$PgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' | Sort-Object FullName -Descending | Select-Object -First 1).DirectoryName
$url = ((Get-Content "$Root\backend\.env" | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=', '')
$base, $query = $url.Split('?', 2)
$keep = @()
if ($query) { $keep = @($query.Split('&') | Where-Object { $_ -and $_ -notmatch '^(uselibpqcompat|pgbouncer|connection_limit|pool_timeout|schema)=' }) }
$tool = if ($keep.Count) { $base + '?' + ($keep -join '&') } else { $base }

$fulls = @(Get-ChildItem "$Backups\full-*.dump" -ErrorAction SilentlyContinue | Sort-Object Name)
if ((Get-Date).DayOfWeek -eq 'Sunday' -or $fulls.Count -eq 0) {
  $file = "$Backups\full-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddHHmm') + '.dump'
  # The Upwork jobs' rows are left out (their table is kept) unless the Storage page includes them.
  $skip = @('--exclude-table-data=public.upwork_jobs', '--exclude-table-data=public.upwork_job_users', '--exclude-table-data=public.upwork_ai_tasks')
  if (Test-Path "$PgBin\psql.exe") {
    $json = (& "$PgBin\psql.exe" $tool -tAc 'SELECT row_to_json(s)::text FROM server_settings s WHERE id = 1' 2>$null) -join ''
    try { if ($json -and (($json | ConvertFrom-Json).backupUpwork -eq $true)) { $skip = @() } } catch { }
  }
  $upworkNote = if ($skip.Count) { 'Upwork jobs left out' } else { 'Upwork jobs included' }
  & "$PgBin\pg_dump.exe" $tool --schema=public --no-owner --no-privileges @skip -Fc -f $file
  if ($LASTEXITCODE -eq 0) { Log "full backup: $file ($([math]::Round((Get-Item $file).Length / 1MB, 1)) MB, $upworkNote)" } else { Log 'FULL BACKUP FAILED' }
} else {
  Push-Location "$Root\backend"
  $out = & $Node 'node_modules\tsx\dist\cli.mjs' 'scripts\backup-changes.ts' $Backups 2>&1
  Pop-Location
  Log ($out -join ' ')
}

# Keep the newest 8 full backups, and the change files from the oldest kept one on.
$fulls = @(Get-ChildItem "$Backups\full-*.dump" -ErrorAction SilentlyContinue | Sort-Object Name)
if ($fulls.Count -gt 8) { $fulls | Select-Object -First ($fulls.Count - 8) | Remove-Item }
$oldest = Get-ChildItem "$Backups\full-*.dump" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -First 1
if ($oldest) {
  $cut = $oldest.Name -replace '^full-', 'changes-' -replace '\.dump$', ''
  Get-ChildItem "$Backups\changes-*.jsonl.gz" -ErrorAction SilentlyContinue | Where-Object { $_.Name -lt $cut } | Remove-Item
}
# The nightly copies of the old database on this VPS (before Supabase): 14 days.
Get-ChildItem "$Backups\romva-*.dump" -ErrorAction SilentlyContinue | Where-Object LastWriteTime -lt (Get-Date).AddDays(-14) | Remove-Item

# Keep this file the same as the newest code's (update.bat brings new code; it does not copy this file).
$template = "$Root\backend\deploy\windows\backup.ps1"
if ((Test-Path $template) -and $PSCommandPath) {
  $fresh = (Get-Content $template -Raw).Replace('__' + 'NODE__', $Node)
  if ($fresh.TrimEnd() -ne (Get-Content $PSCommandPath -Raw).TrimEnd()) {
    Set-Content -Path $PSCommandPath -Value $fresh -Encoding ascii
    Log 'backup.ps1 updated from the newest code'
  }
}
