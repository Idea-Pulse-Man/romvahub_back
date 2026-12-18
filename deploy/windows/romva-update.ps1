# romva update, run by C:\romva\update.bat (as administrator). Everything is automatic:
#   1. the newest code (website + server), built; the database changes applied
#   2. this server's settings from the newest code: Caddy (HTTPS, compression), the nightly backup,
#      the move-kit file and update.bat itself - so a change to them never needs anything typed on the VPS
#   3. romva restarted (Caddy too when its settings changed) and checked
# Everything on screen is also saved in C:\romva\logs\update.log.
$ErrorActionPreference = 'Continue'
$Root = 'C:\romva'
$Here = "$Root\backend\deploy\windows"
New-Item -ItemType Directory -Force -Path "$Root\logs" | Out-Null
Start-Transcript -Path "$Root\logs\update.log" -Append | Out-Null

function Say($text) { Write-Host ''; Write-Host "==> $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "    OK: $text" -ForegroundColor Green }
function Warn($text) { Write-Host "    NOTE: $text" -ForegroundColor Yellow }
function Fail($text) {
  Write-Host ''
  Write-Host "Update FAILED: $text" -ForegroundColor Red
  Write-Host 'Send a screenshot of this window (and C:\romva\logs\update.log).' -ForegroundColor Red
  Stop-Transcript | Out-Null
  exit 1
}
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'

# ---------------------------------------------------------------- 1. code
Say '1/3 The newest code (a few minutes)'
Push-Location "$Root\frontend"
git pull; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Could not get the website code (git pull).' }
yarn install --immutable; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Installing the website packages failed.' }
yarn build; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Building the website failed.' }
Pop-Location
Ok 'Website built.'
Push-Location "$Root\backend"
git pull; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Could not get the server code (git pull).' }
yarn install --immutable; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Installing the server packages failed.' }
yarn build; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'Building the server failed.' }
yarn prisma:deploy; if ($LASTEXITCODE -ne 0) { Pop-Location; Fail 'The database changes could not be applied.' }
Pop-Location
Ok 'Server built, database up to date.'

# ---------------------------------------------------------------- 2. settings
Say '2/3 This server''s settings'
$S = @{}
if (Test-Path "$Root\SECRETS.txt") { Get-Content "$Root\SECRETS.txt" | ForEach-Object { if ($_ -match '^([A-Z_]+)=(.*)$') { $S[$matches[1]] = $matches[2] } } }

# Caddy: HTTPS for the domain; the website compressed (6 MB of code -> about 1.8 MB), /api left as it is
# so the live lists (SSE) stream unchanged.
$CaddyFile = 'C:\tools\Caddyfile'
$Domain = $S['DOMAIN']
if (-not $Domain -and (Test-Path $CaddyFile)) { $Domain = ([regex]::Match((Get-Content $CaddyFile -Raw), '^\s*([^\s,{]+)')).Groups[1].Value }
$restartCaddy = $false
if ($Domain -and (Test-Path $CaddyFile)) {
  $want = @("$Domain, www.$Domain {", '    @notapi not path /api/*', '    encode @notapi zstd gzip', '    reverse_proxy localhost:4000', '}') -join "`r`n"
  $have = (Get-Content $CaddyFile -Raw).Trim()
  if ($have -ne $want.Trim()) {
    Copy-Item $CaddyFile "$CaddyFile.before-update" -Force
    Set-Content -Path $CaddyFile -Value $want -Encoding ascii
    # nssm may answer in UTF-16: its null characters are dropped.
    $caddyExe = (((nssm get caddy Application 2>$null) -join '') -replace "`0", '').Trim()
    $valid = $true
    if ($caddyExe -and (Test-Path $caddyExe)) {
      & $caddyExe validate --config $CaddyFile --adapter caddyfile *> $null
      $valid = ($LASTEXITCODE -eq 0)
    }
    if ($valid) { $restartCaddy = $true; Ok 'Caddy settings updated.' }
    else { Copy-Item "$CaddyFile.before-update" $CaddyFile -Force; Warn 'The new Caddy settings did not pass the check: the old ones were kept.' }
  } else { Ok 'Caddy settings are up to date.' }
} else { Warn 'No C:\tools\Caddyfile or domain found: Caddy left as it is.' }

# The nightly backup (backup.ps1 reads the database link from .env each night).
$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { $Node = 'C:\Program Files\nodejs\node.exe' }
if (Test-Path "$Here\backup.ps1") {
  $fresh = (Get-Content "$Here\backup.ps1" -Raw).Replace('__NODE__', $Node)
  if (-not (Test-Path "$Root\backup.ps1") -or ((Get-Content "$Root\backup.ps1" -Raw).TrimEnd() -ne $fresh.TrimEnd())) {
    Set-Content -Path "$Root\backup.ps1" -Value $fresh -Encoding ascii
    icacls "$Root\backup.ps1" /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null
  }
  if (-not (Get-ScheduledTask -TaskName 'romva backup' -ErrorAction SilentlyContinue)) {
    Register-ScheduledTask -TaskName 'romva backup' -User 'SYSTEM' -RunLevel Highest -Force `
      -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) `
      -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File $Root\backup.ps1") | Out-Null
  }
  Ok 'Nightly backup up to date.'
}

# The move kit and this update: C:\romva\update.bat and make-move-kit.bat run the newest code's files.
Copy-Item "$Here\romva-update.bat" "$Root\update.bat" -Force
Set-Content -Path "$Root\make-move-kit.bat" -Encoding ascii -Value @(
  '@echo off',
  'rem Saves everything a new VPS needs: one zip in C:\romva. Run as administrator.',
  "powershell -NoProfile -ExecutionPolicy Bypass -File $Here\make-move-kit.ps1",
  'pause'
)
Ok 'update.bat and make-move-kit.bat up to date.'

# ---------------------------------------------------------------- 3. restart
Say '3/3 Restarting romva'
if ($restartCaddy) { nssm restart caddy | Out-Null }
nssm restart romva | Out-Null
$healthy = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  try { Invoke-WebRequest 'http://localhost:4000/health' -UseBasicParsing -TimeoutSec 5 | Out-Null; $healthy = $true; break } catch { }
}
if (-not $healthy) { Fail 'romva did not start again. Look at C:\romva\logs\backend.log' }
if ($restartCaddy -and (Get-Service caddy -ErrorAction SilentlyContinue).Status -ne 'Running') {
  Copy-Item "$CaddyFile.before-update" $CaddyFile -Force
  nssm restart caddy | Out-Null
  Warn 'Caddy did not start with the new settings: the old ones are back.'
}
Ok 'romva runs.'

Write-Host ''
Write-Host '======================================================================' -ForegroundColor Green
Write-Host '  Updated.' -ForegroundColor Green
Write-Host '======================================================================' -ForegroundColor Green
Stop-Transcript | Out-Null
