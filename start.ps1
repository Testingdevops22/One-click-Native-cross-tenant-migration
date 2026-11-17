<#
  One-Click Migration v2 - Windows launcher (jump box / hub).
  Usage:
    powershell -ExecutionPolicy Bypass -File .\start.ps1 -Modules          first run: sets up Node.js + PowerShell 7 (portable, no admin) and the Microsoft 365 modules
    powershell -ExecutionPolicy Bypass -File .\start.ps1 -Live             live: your team, no sample waves, new waves are real (own data folder)
    powershell -ExecutionPolicy Bypass -File .\start.ps1                   local only (http://127.0.0.1:4370), demo sign-in until Settings > Microsoft sign-in is set
    powershell -ExecutionPolicy Bypass -File .\start.ps1 -Team -Pfx C:\certs\hub.pfx    serve the team over HTTPS on this machine's name
    powershell -ExecutionPolicy Bypass -File .\start.ps1 -Agent -Hub https://<hub>:4370 -Key ocp_...  [-Insecure]
                                                                      sub-hub: run YOUR steps on this VM for the hub (key: hub > Team > Connect my VM)
    powershell -ExecutionPolicy Bypass -File .\start.ps1 -Live -PickPerson   locked out of Microsoft sign-in? brings the person picker back
  Secrets are read from environment variables only (OC_AUTH_SECRET, OC_MAIL_SECRET, ANTHROPIC_API_KEY, PROOFPOINT_*); set them as
  user or machine environment variables, never in a file in this folder.
#>
param([switch]$Modules, [switch]$Live, [int]$Port = 4370, [switch]$Team, [string]$Pfx = '', [string]$Data = '', [switch]$Agent, [string]$Hub = '', [string]$Key = '', [switch]$Insecure, [switch]$PickPerson, [switch]$SetupOnly)
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot
function Say($m) { Write-Host "> $m" -ForegroundColor Cyan }
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }

Say 'One-Click Migration v2 - checking prerequisites'
# No admin rights needed: if Node.js or PowerShell 7 is missing, a portable copy is downloaded into .\runtime (nothing is installed system-wide).
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$rt = Join-Path $PSScriptRoot 'runtime'; New-Item -ItemType Directory -Force -Path $rt | Out-Null
function Use-Portable { foreach ($d in @((Get-ChildItem $rt -Directory -Filter 'node-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1).FullName, (Join-Path $rt 'pwsh'))) { if ($d -and (Test-Path $d) -and ($env:Path -notlike "*$d*")) { $env:Path = "$d;$env:Path" } } }
function Get-Zip($url, $name) {
  $zip = Join-Path $rt $name
  Say "Downloading $name ..."
  try { Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing } catch { Write-Host "  Download blocked: $url`n  Download it in the browser, save it as $zip, and run this again." -ForegroundColor Red; exit 1 }
  return $zip
}
Use-Portable
if (-not (Have node)) {
  # Windows PowerShell 5.1 returns the JSON array as ONE object through the pipeline, so store it first, then filter.
  $lts = $null
  try { $idx = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing; $lts = @($idx) | ForEach-Object { $_ } | Where-Object { $_.lts -and $_.files -contains 'win-x64-zip' } | Select-Object -First 1 -ExpandProperty version } catch { }
  if ("$lts" -notmatch '^v\d+\.\d+\.\d+$') { $lts = 'v22.21.1' }
  $zip = Get-Zip "https://nodejs.org/dist/$lts/node-$lts-win-x64.zip" "node-$lts-win-x64.zip"
  Expand-Archive -Path $zip -DestinationPath $rt -Force; Remove-Item $zip -Force
  Use-Portable
}
if (-not (Have node)) { Write-Host 'Node.js could not be set up. Send the text above to the app owner.' -ForegroundColor Red; exit 1 }
Write-Host ("  OK Node " + (node -v) + "  (" + (Get-Command node).Source + ")") -ForegroundColor Green
if (-not (Have pwsh)) {
  $ver = '7.4.6'
  try { $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/PowerShell/PowerShell/releases/latest' -UseBasicParsing; $t = "$($rel.tag_name)".TrimStart('v'); if ($t -match '^\d+\.\d+\.\d+$') { $ver = $t } } catch { }
  $zip = Get-Zip "https://github.com/PowerShell/PowerShell/releases/download/v$ver/PowerShell-$ver-win-x64.zip" "PowerShell-$ver-win-x64.zip"
  Expand-Archive -Path $zip -DestinationPath (Join-Path $rt 'pwsh') -Force; Remove-Item $zip -Force
  Use-Portable
}
if (Have pwsh) { $env:OC_PWSH = (Get-Command pwsh).Source; Write-Host ("  OK PowerShell " + (pwsh -NoLogo -NoProfile -Command '$PSVersionTable.PSVersion.ToString()') + "  (" + $env:OC_PWSH + ")") -ForegroundColor Green }
else { Write-Host '  ! PowerShell 7 not available: demo waves only.' -ForegroundColor Yellow }

if ($Modules) {
  Say 'Installing Microsoft 365 modules for the current user (5 to 15 minutes, no admin needed)...'
  if (Have pwsh) { pwsh -NoLogo -NoProfile -Command "Set-PSRepository PSGallery -InstallationPolicy Trusted; Install-Module ExchangeOnlineManagement -Scope CurrentUser -Force -AllowClobber; Install-Module Microsoft.Graph.Authentication -RequiredVersion 2.32.0 -Scope CurrentUser -Force -AllowClobber; Install-Module odmapi -Scope CurrentUser -Force -AllowClobber" }
  powershell -NoLogo -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = 'Tls12'; if (-not (Get-PackageProvider -ListAvailable -Name NuGet -ErrorAction SilentlyContinue)) { Install-PackageProvider -Name NuGet -MinimumVersion 2.8.5.201 -Scope CurrentUser -Force | Out-Null }; Set-PSRepository PSGallery -InstallationPolicy Trusted; Install-Module Microsoft.Online.SharePoint.PowerShell -Scope CurrentUser -Force -AllowClobber"
  Say 'Modules installed.'
}

if ($SetupOnly) { Say 'Setup done.'; exit 0 }
if ($Agent) {
  if (-not $Hub -or -not $Key) { Write-Host 'Agent mode needs -Hub https://<hub>:4370 and -Key ocp_... (hub > Team > Connect my VM).' -ForegroundColor Red; exit 1 }
  Say "Connecting this VM to the hub $Hub (Ctrl+C disconnects)..."
  $a = @('.\agent.js', '--hub', $Hub, '--key', $Key); if ($Insecure) { $a += '--insecure' }
  node @a; exit $LASTEXITCODE
}
if ($PickPerson) { $env:OC_SIGNIN = 'pick' }
$env:OC_PORT = "$Port"
if ($Live) { $env:OC_LIVE = '1'; if (-not $Data) { $Data = Join-Path $PSScriptRoot 'data-live' }; Write-Host "  LIVE mode: real tenants, data in $Data (the demo data is untouched)" -ForegroundColor Green }
if ($Data) { $env:OC_DATA = $Data }
if ($Team) {
  if (-not $Pfx) { Write-Host 'Serving the team needs HTTPS: pass -Pfx <path to a .pfx certificate> (password from env OC_TLS_PASS).' -ForegroundColor Red; exit 1 }
  $env:OC_HOST = '0.0.0.0'; $env:OC_TLS_PFX = $Pfx
  Write-Host "  Team mode: https://$($env:COMPUTERNAME):$Port  (open the firewall for TCP $Port on this machine)" -ForegroundColor Green
}
Say 'Starting One-Click Migration (Ctrl+C stops it)...'
node .\server.js
