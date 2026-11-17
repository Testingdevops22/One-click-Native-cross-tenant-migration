<#
  One-Click Migration v2 - keeps the hub running on the hub VM.
  Starts the hub, restarts it if it stops, and restarts it after every deployment
  (GitHub Actions copies the new version into the app folder and drops a "restart.flag" file there).
  Started at sign-in by the Startup-folder shortcut that install-hub.ps1 creates. No admin rights needed.

  Settings come from hub-settings.json next to the app folder (written by install-hub.ps1):
    { "appDir": "...", "dataDir": "...", "port": 4370, "pfx": "C:\\OneClick\\cert\\hub.pfx", "team": true, "live": true }
  Secrets (OC_TLS_PASS, OC_AUTH_SECRET, OC_MAIL_SECRET...) stay in user environment variables, never in that file.
#>
param([string]$Settings = (Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'hub-settings.json'))
$ErrorActionPreference = 'Stop'
$cfg = Get-Content $Settings -Raw | ConvertFrom-Json
$app = $cfg.appDir; $log = Join-Path (Split-Path $app -Parent) 'logs'; New-Item -ItemType Directory -Force -Path $log | Out-Null
function Log($m) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m"; Write-Host $l; Add-Content -Path (Join-Path $log 'hub-service.log') -Value $l }
function NodeExe {
  $p = Get-ChildItem (Join-Path $app 'runtime') -Directory -Filter 'node-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($p) { return (Join-Path $p.FullName 'node.exe') }
  $c = Get-Command node -ErrorAction SilentlyContinue; if ($c) { return $c.Source }
  throw 'Node.js not found: run start.ps1 -Modules once in the app folder.'
}
# user environment variables (secrets) for the hub process
foreach ($n in 'OC_TLS_PASS','OC_AUTH_SECRET','OC_MAIL_SECRET','ANTHROPIC_API_KEY','PROOFPOINT_ENDPOINT','PROOFPOINT_API_KEY') { $v = [Environment]::GetEnvironmentVariable($n, 'User'); if ($v) { Set-Item -Path "env:$n" -Value $v } }
$pw = Get-ChildItem (Join-Path $app 'runtime\pwsh') -Filter pwsh.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if ($pw) { $env:OC_PWSH = $pw.FullName; $env:Path = "$($pw.DirectoryName);$env:Path" }
$env:OC_PORT = "$($cfg.port)"; $env:OC_DATA = $cfg.dataDir; $env:OC_PORT_STRICT = '1'
if ($cfg.live) { $env:OC_LIVE = '1' }
if ($cfg.team) { $env:OC_HOST = '0.0.0.0'; if ($cfg.pfx) { $env:OC_TLS_PFX = $cfg.pfx } }
$flag = Join-Path $app 'restart.flag'
Log "Hub service started (app $app, data $($cfg.dataDir), port $($cfg.port))"
while ($true) {
  if (Test-Path $flag) { Remove-Item $flag -Force -ErrorAction SilentlyContinue }
  $node = NodeExe
  $p = Start-Process -FilePath $node -ArgumentList @("`"$(Join-Path $app 'server.js')`"") -WorkingDirectory $app -PassThru -NoNewWindow -RedirectStandardOutput (Join-Path $log 'hub.out.log') -RedirectStandardError (Join-Path $log 'hub.err.log')
  Log "Hub started (pid $($p.Id))"
  while (-not $p.HasExited) {
    Start-Sleep -Seconds 3
    if (Test-Path $flag) { Log 'New version deployed: restarting the hub'; try { Stop-Process -Id $p.Id -Force } catch { }; Start-Sleep -Seconds 2; break }
  }
  if (-not (Test-Path $flag)) { Log "Hub stopped (exit $($p.ExitCode)). Restarting in 5 seconds. See logs\hub.err.log"; Start-Sleep -Seconds 5 }
}
