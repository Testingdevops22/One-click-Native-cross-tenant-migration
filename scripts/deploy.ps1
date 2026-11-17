<#
  One-Click Migration v2 - deployment step run by GitHub Actions on the hub VM (self-hosted runner, label oc-hub).
  Copies the new version over the app folder (data, runtime and settings are never touched) and asks the hub service to restart.
#>
param([string]$Source = $env:GITHUB_WORKSPACE, [string]$Commit = $env:GITHUB_SHA)
$ErrorActionPreference = 'Stop'
$base = if ($env:RUNNER_WORKSPACE) { Split-Path (Split-Path (Split-Path $env:RUNNER_WORKSPACE -Parent) -Parent) -Parent } else { '' }   # ...\OneClick\runner\_work\<repo> -> ...\OneClick
if (-not $base -or -not (Test-Path (Join-Path $base 'hub-settings.json'))) { $base = 'C:\OneClick' }
$cfg = Get-Content (Join-Path $base 'hub-settings.json') -Raw | ConvertFrom-Json
$app = $cfg.appDir
Write-Host "Deploying $Commit to $app"
robocopy $Source $app /MIR /XD data data-live data-old* runtime .git .github node_modules /XF restart.flag hub-settings.json /NFL /NDL /NJH /NP
if ($LASTEXITCODE -ge 8) { throw "Copy failed (robocopy exit $LASTEXITCODE)" }
"$Commit $(Get-Date -Format s)" | Set-Content -Path (Join-Path $app 'VERSION') -Encoding ASCII
New-Item -ItemType File -Force -Path (Join-Path $app 'restart.flag') | Out-Null
$scheme = if ($cfg.pfx) { 'https' } else { 'http' }
$url = "$($scheme)://127.0.0.1:$($cfg.port)/api/me"
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 3
  if (Test-Path (Join-Path $app 'restart.flag')) { continue }   # hub service has not picked it up yet
  $code = & curl.exe -s -k -o NUL -w '%{http_code}' $url
  if ($code -in '200', '401') { Write-Host "Hub is back on the new version ($url -> $code)"; exit 0 }
}
throw "The hub did not come back within 90 seconds. Check $base\logs\hub.err.log and that the hub service is running (Startup folder 'OneClick hub.cmd')."
