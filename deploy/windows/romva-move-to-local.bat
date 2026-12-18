<# : -- batch part: PowerShell reads this block as a comment --
@echo off
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$f='%~f0'; Invoke-Expression ([System.IO.File]::ReadAllText($f))"
pause
exit /b
#>

# ============================================================================
# Move romva's database from Supabase to the PostgreSQL on THIS VPS (run ON THE
# VPS that serves romva.space, once). The reverse of romva-move-to-supabase.bat.
#
# Before: run C:\romva\update.bat (the newest code). On a NEW VPS: first
# romva-vps-setup.bat with the move kit, then this file, then point the DNS.
#
# It:
#   1. checks: the server uses Supabase now, PostgreSQL runs here, Supabase answers
#   2. stops the server (nothing is written while it copies) and saves the whole
#      Supabase database to C:\romva\backups\from-supabase-<time>.dump
#   3. saves the old database on this VPS (from before Supabase), then makes it new
#   4. loads the copy and checks every table has the same number of rows as Supabase
#   5. switches the server to this VPS's database and starts it (switched back if
#      it does not start)
#   6. backups as now (full every Sunday, only the changes on the other nights);
#      makes the first full backup now
#
# Supabase is left as it is (not used any more): keep it a few days, then pause it.
# Everything on screen is also saved in C:\romva\move-to-local-log.txt.
# ============================================================================

$ErrorActionPreference = 'Continue'
$Root = 'C:\romva'
$Backups = "$Root\backups"
New-Item -ItemType Directory -Force -Path $Backups, "$Root\logs" | Out-Null
Start-Transcript -Path "$Root\move-to-local-log.txt" -Append | Out-Null

function Say($text) { Write-Host ''; Write-Host "==> $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "    OK: $text" -ForegroundColor Green }
function Warn($text) { Write-Host "    NOTE: $text" -ForegroundColor Yellow }
function Fail($text) {
  Write-Host ''
  Write-Host "STOPPED: $text" -ForegroundColor Red
  Write-Host 'The server still uses Supabase, as before.' -ForegroundColor Red
  Write-Host 'Send a screenshot of this window (and C:\romva\move-to-local-log.txt).' -ForegroundColor Red
  Stop-Transcript | Out-Null
  Read-Host 'Press Enter to close'
  exit 1
}

# ---------------------------------------------------------------- what is here
$SecretsFile = "$Root\SECRETS.txt"
$S = @{}
if (Test-Path $SecretsFile) {
  Get-Content $SecretsFile | ForEach-Object { if ($_ -match '^([A-Z_]+)=(.*)$') { $S[$matches[1]] = $matches[2] } }
}
if (-not $S['DB_PASSWORD']) { Fail 'C:\romva\SECRETS.txt has no DB_PASSWORD (was this VPS set up with romva-vps-setup.bat?).' }
$PgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).DirectoryName
if (-not $PgBin) { Fail 'PostgreSQL is not installed on this VPS (run romva-vps-setup.bat first).' }
$Local = "postgresql://romva:$($S['DB_PASSWORD'])@localhost:5432/romva"
$EnvFile = "$Root\backend\.env"
if (-not (Test-Path $EnvFile)) { Fail 'C:\romva\backend\.env was not found.' }
$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { $Node = 'C:\Program Files\nodejs\node.exe' }

function Psql($url, $sql) { (& "$PgBin\psql.exe" $url -tAc $sql 2>$null) -join "`n" }
function Admin($sql) { (& "$PgBin\psql.exe" -U postgres -h localhost -d postgres -tAc $sql 2>$null) -join "`n" }
# Every table's row count in one query (no double quotes on the command line: Windows PowerShell drops them).
$CountSql = "select table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1"
function Counts($url) {
  $map = [ordered]@{}
  foreach ($row in (& "$PgBin\psql.exe" $url -tAc $CountSql 2>$null)) { if ($row -match '^(.+)=(\d+)$') { $map[$matches[1]] = $matches[2] } }
  return $map
}

Write-Host ''
Write-Host '  Move the romva database from Supabase to this VPS' -ForegroundColor White
Write-Host '  About 5-15 minutes. The website is offline for a few minutes in the middle.' -ForegroundColor White

# ---------------------------------------------------------------- 1. checks
Say '1/6 Checking'
$Current = ((Get-Content $EnvFile | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=', '')
if ($Current -notmatch 'supabase\.com') { Fail 'The server does not use Supabase (C:\romva\backend\.env): its database is already on this VPS. Nothing to move.' }
$base, $query = $Current.Split('?', 2)
$keep = @(); if ($query) { $keep = @($query.Split('&') | Where-Object { $_ -and $_ -notmatch '^(uselibpqcompat|pgbouncer|connection_limit|pool_timeout|schema)=' }) }
$Supa = if ($keep.Count) { $base + '?' + ($keep -join '&') } else { $base }

if ((Psql $Supa 'select 1').Trim() -ne '1') {
  $myIp = ''; try { $myIp = (Invoke-RestMethod 'https://api.ipify.org' -TimeoutSec 10).ToString().Trim() } catch { }
  Fail ("Could not reach the Supabase database. In Supabase -> Project Settings -> Database -> Network Restrictions, " +
        "allow this VPS's IP address $myIp, and check the project is not paused. Then run this file again.")
}
$supaMajor = [int][math]::Floor([int]("0" + (Psql $Supa 'show server_version_num').Trim()) / 10000)
$toolMajor = 0; if ((& "$PgBin\pg_dump.exe" --version) -match '(\d+)\.') { $toolMajor = [int]$matches[1] }
if ($supaMajor -gt $toolMajor) { Fail "Supabase runs PostgreSQL $supaMajor, this VPS has $toolMajor. Install PostgreSQL $supaMajor here (choco install postgresql$supaMajor), then run this file again." }
$mb = [math]::Round([int64]("0" + (Psql $Supa 'select pg_database_size(current_database())').Trim()) / 1MB)
$bids = (Psql $Supa 'select count(*) from bids').Trim()
Ok "Supabase (PostgreSQL $supaMajor): $mb MB, $bids applications."

# PostgreSQL on this VPS: running, and its 'postgres' user's password known.
Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Where-Object Status -ne 'Running' | ForEach-Object {
  Set-Service -Name $_.Name -StartupType Automatic -ErrorAction SilentlyContinue
  Start-Service -Name $_.Name -ErrorAction SilentlyContinue
}
$env:PGPASSWORD = $S['PG_ADMIN_PASSWORD']
if ((Admin 'select 1').Trim() -ne '1') {
  Warn "The password of PostgreSQL's 'postgres' user is needed (it is not in C:\romva\SECRETS.txt, or it changed)."
  $secure = Read-Host "Type the password of the 'postgres' database user - it is not shown" -AsSecureString
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  if ((Admin 'select 1').Trim() -ne '1') { Fail "Could not sign in to the PostgreSQL on this VPS as 'postgres'." }
  $S['PG_ADMIN_PASSWORD'] = $env:PGPASSWORD
  $lines = @('# romva server passwords - keep this file safe.')
  $lines += $S.Keys | Sort-Object | ForEach-Object { "$_=$($S[$_])" }
  Set-Content -Path $SecretsFile -Value $lines -Encoding ascii
  icacls $SecretsFile /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null
}
Ok "PostgreSQL $toolMajor runs on this VPS."

$freeMb = [math]::Round((Get-PSDrive C).Free / 1MB)
if ($freeMb -lt ($mb * 4 + 1024)) { Fail "Drive C: has $freeMb MB free; the move needs about $($mb * 4 + 1024) MB (the copy, the database and its first backup)." }

Write-Host ''
Write-Host '    The database on THIS VPS is replaced by the one in Supabase (the old one, from before' -ForegroundColor White
Write-Host '    the move to Supabase, is saved to C:\romva\backups first). Supabase itself is not changed.' -ForegroundColor White
$answer = Read-Host 'Type YES to go on'
if ($answer -ne 'YES') { Fail 'Stopped: nothing was changed.' }

# ---------------------------------------------------------------- 2. stop + copy
Say '2/6 Stopping the server and copying the Supabase database (a few minutes)'
nssm stop romva 2>$null | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$Dump = "$Backups\from-supabase-$stamp.dump"
& "$PgBin\pg_dump.exe" $Supa --schema=public --no-owner --no-privileges -Fc -f $Dump
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Dump)) { nssm start romva | Out-Null; Fail 'The Supabase database could not be copied.' }
Ok "Copied: $Dump ($([math]::Round((Get-Item $Dump).Length / 1MB, 1)) MB)"

# ---------------------------------------------------------------- 3. the database here
Say '3/6 Saving the old database on this VPS and making it new'
$oldTables = [int]("0" + (Psql $Local "select count(*) from pg_tables where schemaname = 'public'").Trim())
if ($oldTables -gt 0) {
  $Old = "$Backups\local-before-move-$stamp.dump"
  & "$PgBin\pg_dump.exe" $Local --schema=public --no-owner --no-privileges -Fc -f $Old
  if ($LASTEXITCODE -eq 0) { Ok "Old database saved: $Old" } else { Warn 'The old database could not be saved (it is replaced all the same: it is from before Supabase).' }
}
$role = (Admin "select 1 from pg_roles where rolname = 'romva'").Trim()
if ($role -eq '1') { Admin "ALTER USER romva WITH PASSWORD '$($S['DB_PASSWORD'])';" | Out-Null }
else { Admin "CREATE USER romva WITH PASSWORD '$($S['DB_PASSWORD'])';" | Out-Null }
Admin 'DROP DATABASE IF EXISTS romva WITH (FORCE);' | Out-Null
Admin 'CREATE DATABASE romva OWNER romva;' | Out-Null
if ((Psql $Local 'select 1').Trim() -ne '1') { nssm start romva | Out-Null; Fail 'The new database on this VPS could not be made.' }
Ok 'An empty romva database is ready (only this VPS can reach it).'

# ---------------------------------------------------------------- 4. load + check
Say '4/6 Loading the copy and checking every table'
& "$PgBin\pg_restore.exe" --no-owner --no-privileges -d $Local $Dump
Write-Host '    (Red lines like "already exists" are harmless: the counts below decide.)' -ForegroundColor DarkGray
$there = Counts $Supa
$here = Counts $Local
if ($there.Count -eq 0) { nssm start romva | Out-Null; Fail 'Could not count the tables in Supabase.' }
$bad = 0
Write-Host ''
Write-Host ('    {0,-34} {1,10} {2,10}' -f 'Table', 'Supabase', 'this VPS')
foreach ($name in $there.Keys) {
  $a = $there[$name]
  $b = if ($here.Contains($name)) { $here[$name] } else { '-' }
  $mark = if ($a -eq $b) { '' } else { $bad++; '  <- DIFFERENT' }
  Write-Host ('    {0,-34} {1,10} {2,10}{3}' -f $name, $a, $b, $mark)
}
if ($bad -gt 0) { nssm start romva | Out-Null; Fail "$bad table(s) did not copy completely." }
Ok "Every table ($($there.Count)) has the same number of rows on this VPS."

# ---------------------------------------------------------------- 5. switch
Say '5/6 Switching the server to the database on this VPS'
Copy-Item $EnvFile "$EnvFile.before-local" -Force
$lines = @(Get-Content $EnvFile | Where-Object { $_ -notmatch '^(DATABASE_URL|DIRECT_URL|DATABASE_SIZE_LIMIT_MB)=' -and $_ -notmatch '^# (LOCAL_DATABASE_URL|The database on this VPS)' })
$lines += "DATABASE_URL=$Local"
$lines += '# The database on this VPS (since romva-move-to-local.bat): the disk is the limit, not Supabase Free''s 500 MB.'
$lines += 'DATABASE_SIZE_LIMIT_MB=20000'
Set-Content -Path $EnvFile -Value $lines -Encoding ascii
nssm start romva | Out-Null
$healthy = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  try { Invoke-WebRequest 'http://localhost:4000/health' -UseBasicParsing -TimeoutSec 5 | Out-Null; $healthy = $true; break } catch { }
}
if (-not $healthy) {
  Copy-Item "$EnvFile.before-local" $EnvFile -Force
  nssm restart romva | Out-Null
  Fail 'The server did not start with the database on this VPS, so it was switched back to Supabase. Look at C:\romva\logs\backend.log'
}
Ok 'The server runs on the database on this VPS now.'

# ---------------------------------------------------------------- 6. backups
Say '6/6 Backups: full every Sunday (keeps 8), only the changes on the other nights'
$template = "$Root\backend\deploy\windows\backup.ps1"
if (Test-Path $template) {
  Set-Content -Path "$Root\backup.ps1" -Value ((Get-Content $template -Raw).Replace('__NODE__', $Node)) -Encoding ascii
  icacls "$Root\backup.ps1" /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null
  Register-ScheduledTask -TaskName 'romva backup' -User 'SYSTEM' -RunLevel Highest -Force `
    -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) `
    -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File $Root\backup.ps1") | Out-Null
} else { Warn 'backend\deploy\windows\backup.ps1 is missing: the nightly backup was left as it was (run C:\romva\update.bat).' }
if (Test-Path "$Root\backend\deploy\windows\make-move-kit.ps1") {
  Copy-Item "$Root\backend\deploy\windows\make-move-kit.ps1" "$Root\make-move-kit.ps1" -Force
  icacls "$Root\make-move-kit.ps1" /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null
}
# The first full backup now (the nightly changes count from it).
$start = (Get-Date).ToUniversalTime()
& "$PgBin\pg_dump.exe" $Local --schema=public --no-owner --no-privileges -Fc -f ("$Backups\full-" + $start.ToString('yyyyMMddHHmm') + '.dump')
if ($LASTEXITCODE -eq 0) {
  Set-Content -Path "$Backups\changes-state.json" -Value ('{"lastStart": "' + $start.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') + '"}') -Encoding ascii
  Ok 'First full backup made. From tonight: the changes every night, a full backup every Sunday.'
} else { Warn 'The first full backup failed: tonight''s backup makes one.' }
Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue

Write-Host ''
Write-Host '======================================================================' -ForegroundColor Green
Write-Host '  DONE. romva runs on the database on this VPS now.' -ForegroundColor Green
Write-Host '======================================================================' -ForegroundColor Green
Write-Host ''
Write-Host '  Open https://www.romva.space and check your applications and Upwork jobs are there.'
Write-Host "  The Supabase copy: $Dump"
Write-Host '  Supabase is not used any more but was not changed: keep it a few days, then pause the project.'
Write-Host "  To go back to Supabase if ever needed: copy $EnvFile.before-local over .env and restart the romva service"
Write-Host '  (what was written here meanwhile would not be in Supabase).'
Write-Host ''
Stop-Transcript | Out-Null
