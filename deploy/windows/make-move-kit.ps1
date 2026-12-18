# The romva move kit: everything on this VPS that a new VPS needs, in ONE zip file.
# Run it with C:\romva\backend\deploy\windows\make-move-kit.bat (or C:\romva\make-move-kit.bat).
#
# The database is in Supabase, or on this VPS (since romva-move-to-local.bat). The kit carries:
#   backend.env      the settings (database link + secret keys: nobody signs in again)
#   SECRETS.txt      the passwords
#   files\           the Resume folder (Word/PDF copies + the kept old Resumes)
#   backups\         a full copy of the database made NOW (on a database on this VPS: what the new VPS
#                    loads), the newest weekly full backup with the nightly changes after it, and the
#                    safety copies from before Supabase / before the move back
#   romva-vps-setup.bat next to the kit, so the zip is all the new VPS needs.
# With the database on this VPS, romva can be stopped here first, so nothing written after the copy is lost.
# It also writes C:\romva\stop-this-server.bat: run it on THIS VPS once the new one works.
$ErrorActionPreference = 'Continue'
$Root = 'C:\romva'
$Stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$Out = "$Root\romva-move"                 # what goes in the zip
$kit = "$Out\romva-move-kit"
$Zip = "$Root\romva-move-$Stamp.zip"
function Step($t) { Write-Host ''; Write-Host "==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    OK: $t" -ForegroundColor Green }
function Warn($t) { Write-Host "    NOTE: $t" -ForegroundColor Yellow }
function Stop-Kit($t) { Write-Host ''; Write-Host "FAILED: $t" -ForegroundColor Red; exit 1 }
function Copy-Folder($from, $to) {
  # robocopy: fast, long paths, keeps dates. Exit codes below 8 mean success.
  robocopy $from $to /E /COPY:DAT /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
  return ($LASTEXITCODE -lt 8)
}
function SizeMb($path) { [math]::Round(((Get-ChildItem $path -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1) }

if (-not (Test-Path "$Root\backend\.env")) { Stop-Kit 'C:\romva\backend\.env was not found: this is not the romva VPS.' }
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $kit, "$kit\backups" | Out-Null
icacls $Out /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null

# ---------------------------------------------------------------- settings
Step '1/5 Settings and passwords'
Copy-Item "$Root\backend\.env" "$kit\backend.env" -Force
if (Test-Path "$Root\SECRETS.txt") { Copy-Item "$Root\SECRETS.txt" "$kit\SECRETS.txt" -Force } else { Warn 'C:\romva\SECRETS.txt not found (left out).' }
if (Test-Path 'C:\tools\Caddyfile') { Copy-Item 'C:\tools\Caddyfile' "$kit\Caddyfile" -Force }
Ok 'backend.env, SECRETS.txt'

# The database link for pg_dump/psql (the options only Node knows are dropped).
$PgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).DirectoryName
$url = ((Get-Content "$Root\backend\.env" | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=', '')
$base, $query = $url.Split('?', 2)
$keep = @(); if ($query) { $keep = @($query.Split('&') | Where-Object { $_ -and $_ -notmatch '^(uselibpqcompat|pgbouncer|connection_limit|pool_timeout|schema)=' }) }
$DbTool = if ($keep.Count) { $base + '?' + ($keep -join '&') } else { $base }
$OnSupabase = $url -match 'supabase\.com'

# ---------------------------------------------------------------- database copy
if (-not $OnSupabase) {
  # The database is on this VPS: the new VPS gets this copy. What romva writes after it would be lost,
  # so for a move romva stops here first (nssm start romva starts it again).
  Write-Host ''
  Write-Host '    The database is on THIS VPS: the new VPS gets the copy made now.' -ForegroundColor White
  Write-Host '    Moving? Then romva stops here now, so nothing written after the copy is lost.' -ForegroundColor White
  $answer = Read-Host 'Type YES to stop romva on this VPS and make the kit (NO: keep it running, a copy only)'
  if ($answer -eq 'YES') {
    nssm stop romva 2>$null | Out-Null
    Ok 'romva is stopped on this VPS (to start it again: nssm start romva).'
  }
}
Step '2/5 A full copy of the database, made now (a few minutes)'
$settingsJson = ''
if ($PgBin) {
  $settingsJson = (& "$PgBin\psql.exe" $DbTool -tAc 'SELECT row_to_json(s)::text FROM server_settings s WHERE id = 1' 2>$null) -join ''
  $dumpStart = (Get-Date).ToUniversalTime()
  $dump = "$kit\backups\full-" + $dumpStart.ToString('yyyyMMddHHmm') + '.dump'
  & "$PgBin\pg_dump.exe" $DbTool --schema=public --no-owner --no-privileges -Fc -f $dump
  if ($LASTEXITCODE -eq 0) {
    # The new VPS's nightly changes start from this copy (not from nothing = the whole database again).
    Set-Content "$kit\backups\changes-state.json" -Encoding ascii -Value ('{"lastStart":"' + $dumpStart.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') + '"}')
    Ok "Database copy: $([math]::Round((Get-Item $dump).Length / 1MB, 1)) MB (Upwork jobs included)"
  } else {
    Remove-Item $dump -ErrorAction SilentlyContinue
    if (-not $OnSupabase) { Stop-Kit 'The database copy failed: a kit without it cannot move a database that is on this VPS.' }
    Warn 'The database copy failed (Supabase unreachable?). The kit still works: the database stays in Supabase.'
  }
} elseif (-not $OnSupabase) { Stop-Kit 'PostgreSQL tools not found on this VPS: the database cannot be copied.'
} else { Warn 'PostgreSQL tools not found on this VPS: no database copy in the kit.' }

# ---------------------------------------------------------------- Resume folder
Step '3/5 The Resume folder'
$folder = "$Root\files"
try { $chosen = ($settingsJson | ConvertFrom-Json).resumeFolder; if ($chosen -and $chosen.Trim()) { $folder = $chosen.Trim() } } catch { }
if (Test-Path $folder) {
  if (-not (Copy-Folder $folder "$kit\files")) { Stop-Kit "Could not copy the Resume folder $folder" }
  Set-Content "$kit\resume-folder.txt" -Value $folder -Encoding ascii
  Ok "$folder ($(SizeMb "$kit\files") MB)"
} else { Warn "The Resume folder $folder does not exist (nothing to copy)." }

# ---------------------------------------------------------------- backups
Step '4/5 The backups'
$Backups = "$Root\backups"
$newest = Get-ChildItem "$Backups\full-*.dump" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
if ($newest) {
  Copy-Item $newest.FullName "$kit\backups\" -Force
  $cut = $newest.Name -replace '^full-', 'changes-' -replace '\.dump$', ''
  Get-ChildItem "$Backups\changes-*.jsonl.gz" -ErrorAction SilentlyContinue | Where-Object { $_.Name -gt $cut } | Copy-Item -Destination "$kit\backups\" -Force
}
Get-ChildItem "$Backups\before-supabase-*.dump", "$Backups\local-before-move-*.dump" -ErrorAction SilentlyContinue | Copy-Item -Destination "$kit\backups\" -Force
if (-not (Test-Path "$kit\backups\changes-state.json") -and (Test-Path "$Backups\changes-state.json")) { Copy-Item "$Backups\changes-state.json" "$kit\backups\" -Force }
Ok "$((Get-ChildItem "$kit\backups" -File).Count) files ($(SizeMb "$kit\backups") MB): the copy made now, the newest weekly full + its nightly changes, the before-Supabase copy"

# ---------------------------------------------------------------- setup + readme + zip
Step '5/5 The setup file, the instructions and the zip'
$setup = "$Root\backend\deploy\windows\romva-vps-setup.bat"
if (-not (Test-Path $setup)) { Stop-Kit "$setup not found. Run C:\romva\update.bat first." }
Copy-Item $setup "$Out\romva-vps-setup.bat" -Force
$oldIp = ''; try { $oldIp = (Invoke-RestMethod 'https://api.ipify.org' -TimeoutSec 10).ToString().Trim() } catch { }
$readme = @(
  ('romva move kit - made ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') + " on the VPS $oldIp"),
  '',
  'KEEP THIS PRIVATE: it holds the secret keys, the database password and a full copy of the database.',
  ''
)
if ($OnSupabase) {
  $readme += @(
    'To move romva to the NEW VPS (the database stays in Supabase):',
    '  1. Supabase -> Project Settings -> Database -> Network Restrictions: ADD the new VPS IP address',
    '     (keep the old one until step 6).',
    '  2. Copy the zip to the new VPS (Remote Desktop: copy the file here, paste it on the new desktop).',
    '  3. Unzip it there. Right-click romva-move\romva-vps-setup.bat -> Run as administrator. Wait 20-30 minutes.',
    '     It restores the settings, the Resume folder and the backups from romva-move-kit.',
    '  4. Namecheap -> Domain List -> romva.space -> Advanced DNS: A records @ and www -> the new VPS IP.',
    '  5. Wait 5-30 minutes, open https://www.romva.space and sign in (the same accounts, no new sign-in).',
    '  6. On the OLD VPS: right-click C:\romva\stop-this-server.bat -> Run as administrator',
    '     (two servers on one database answer Telegram twice and run the night jobs twice).',
    '     Then remove the old IP address in Supabase Network Restrictions.',
    '',
    'To put the database on the new VPS instead of Supabase: after step 3, on the new VPS run',
    '  C:\romva\backend\deploy\windows\romva-move-to-local.bat (as administrator), then steps 4-6.',
    ''
  )
} else {
  $readme += @(
    'To move romva to the NEW VPS (the database moves with it: it is in this kit):',
    '  1. Copy the zip to the new VPS (Remote Desktop: copy the file here, paste it on the new desktop).',
    '  2. Unzip it there. Right-click romva-move\romva-vps-setup.bat -> Run as administrator. Wait 20-30 minutes.',
    '     It loads the database, the settings, the Resume folder and the backups from romva-move-kit.',
    '  3. Namecheap -> Domain List -> romva.space -> Advanced DNS: A records @ and www -> the new VPS IP.',
    '  4. Wait 5-30 minutes, open https://www.romva.space and sign in (the same accounts, no new sign-in).',
    '  5. On the OLD VPS: right-click C:\romva\stop-this-server.bat -> Run as administrator, so it stays off.',
    '     (If romva was not stopped when this kit was made, what it saved after that is not on the new VPS.)',
    ''
  )
}
$readme += @(
  'Inside romva-move-kit:',
  '  backend.env, SECRETS.txt   settings and passwords',
  '  files\                     the Resume folder (resume-folder.txt = where it was)',
  '  backups\                   full-*.dump = whole database; changes-*.jsonl.gz = nightly changes',
  '                             (put back with: yarn backup:restore --folder C:\romva\backups --target <link>)'
)
Set-Content "$Out\README.txt" -Value $readme -Encoding ascii

# The old server's off switch, for step 6.
Set-Content -Path "$Root\stop-this-server.bat" -Encoding ascii -Value @(
  '@echo off',
  'rem After the move: stops romva on THIS (old) VPS so only the new VPS runs it. Run as administrator.',
  'nssm stop romva',
  'nssm set romva Start SERVICE_DEMAND_START',
  'nssm stop caddy',
  'nssm set caddy Start SERVICE_DEMAND_START',
  'schtasks /Change /TN "romva backup" /DISABLE',
  'echo romva is stopped on this VPS. (To start it again: nssm start romva and nssm start caddy)',
  'pause'
)

if (Test-Path $Zip) { Remove-Item $Zip -Force }
Push-Location $Root
& tar.exe -a -c -f $Zip 'romva-move' 2>$null
$tarOk = ($LASTEXITCODE -eq 0) -and (Test-Path $Zip)
Pop-Location
if (-not $tarOk) {
  Remove-Item $Zip -ErrorAction SilentlyContinue
  Compress-Archive -Path $Out -DestinationPath $Zip -Force
}
if (-not (Test-Path $Zip)) { Stop-Kit 'The zip could not be made. The folder C:\romva\romva-move is ready: copy that instead.' }
icacls $Zip /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null

Write-Host ''
Write-Host '======================================================================' -ForegroundColor Green
Write-Host "  DONE: $Zip ($([math]::Round((Get-Item $Zip).Length / 1MB, 1)) MB)" -ForegroundColor Green
Write-Host '======================================================================' -ForegroundColor Green
Write-Host '  Copy it to the new VPS and follow README.txt inside (6 steps).'
Write-Host '  romva keeps running on this VPS until you run C:\romva\stop-this-server.bat.'
Start-Process explorer.exe "/select,$Zip"
