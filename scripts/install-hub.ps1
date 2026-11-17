<#
  One-Click Migration v2 - one-time setup of the HUB on a client VM. No admin rights needed.
  Run it from the unzipped app folder (or a clone of the repo):
    powershell -ExecutionPolicy Bypass -File .\scripts\install-hub.ps1                 HTTPS for the team, self-signed certificate
    powershell -ExecutionPolicy Bypass -File .\scripts\install-hub.ps1 -Pfx C:\certs\hub.pfx   use the client's certificate (password in user env OC_TLS_PASS)
  What it does:
    C:\OneClick\app      the app (GitHub Actions deploys new versions here)
    C:\OneClick\data     the hub's data (never touched by deployments)
    C:\OneClick\logs     hub logs
    C:\OneClick\cert     the self-signed certificate, if one is created
    Startup folder       "OneClick hub.cmd" so the hub starts when you sign in to this VM
  Still needed from client IT (admin): allow inbound TCP <Port> on this VM from the other migration VMs.
#>
param([string]$Base = 'C:\OneClick', [int]$Port = 4370, [string]$Pfx = '', [switch]$LocalOnly, [switch]$Demo)
$ErrorActionPreference = 'Stop'
function Say($m) { Write-Host "> $m" -ForegroundColor Cyan }
$src = Split-Path $PSScriptRoot -Parent
$app = Join-Path $Base 'app'; $data = Join-Path $Base 'data'
New-Item -ItemType Directory -Force -Path $Base, $app, $data, (Join-Path $Base 'logs') | Out-Null

if ((Resolve-Path $src).Path -ne (Resolve-Path $app).Path) {
  Say "Copying the app to $app"
  robocopy $src $app /MIR /XD data data-live data-old* .git node_modules /XF restart.flag /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copy failed (robocopy $LASTEXITCODE)" }
}
Say 'Setting up Node.js, PowerShell 7 and the Microsoft 365 modules (portable, for this user)'
& powershell -ExecutionPolicy Bypass -File (Join-Path $app 'start.ps1') -Modules -SetupOnly
if ($LASTEXITCODE) { throw 'Setup failed: see the messages above.' }

if (-not $LocalOnly -and -not $Pfx) {
  $Pfx = Join-Path $Base 'cert\hub.pfx'
  if (-not (Test-Path $Pfx)) {
    Say 'Creating a self-signed HTTPS certificate for this VM (CurrentUser store)'
    New-Item -ItemType Directory -Force -Path (Split-Path $Pfx) | Out-Null
    $fqdn = try { [System.Net.Dns]::GetHostEntry($env:COMPUTERNAME).HostName } catch { $env:COMPUTERNAME }
    $c = New-SelfSignedCertificate -DnsName @($fqdn, $env:COMPUTERNAME, 'localhost') -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddYears(2) -FriendlyName 'One-Click Migration hub'
    $pass = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
    Export-PfxCertificate -Cert $c -FilePath $Pfx -Password (ConvertTo-SecureString $pass -AsPlainText -Force) | Out-Null
    Export-Certificate -Cert $c -FilePath (Join-Path (Split-Path $Pfx) 'hub.cer') | Out-Null
    [Environment]::SetEnvironmentVariable('OC_TLS_PASS', $pass, 'User'); $env:OC_TLS_PASS = $pass
    Write-Host "  Certificate for $fqdn. Engineers can trust it by importing $(Join-Path (Split-Path $Pfx) 'hub.cer') (Trusted Root, current user)." -ForegroundColor Green
  }
}
$cfg = [ordered]@{ appDir = $app; dataDir = $data; port = $Port; pfx = $(if ($LocalOnly) { '' } else { $Pfx }); team = (-not $LocalOnly); live = (-not $Demo) }
$cfg | ConvertTo-Json | Set-Content -Path (Join-Path $Base 'hub-settings.json') -Encoding UTF8

$startup = [Environment]::GetFolderPath('Startup')
$cmd = Join-Path $startup 'OneClick hub.cmd'
"@echo off`r`nstart `"OneClick hub`" /min powershell -NoProfile -ExecutionPolicy Bypass -File `"$app\scripts\hub-service.ps1`"" | Set-Content -Path $cmd -Encoding ASCII
Say "Hub will start automatically when you sign in to this VM ($cmd)"
Start-Process powershell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$app\scripts\hub-service.ps1`"") -WindowStyle Minimized
$fqdn = try { [System.Net.Dns]::GetHostEntry($env:COMPUTERNAME).HostName } catch { $env:COMPUTERNAME }
$url = if ($LocalOnly) { "http://127.0.0.1:$Port" } else { "https://$($fqdn):$Port" }
Write-Host "`n  Hub starting: $url" -ForegroundColor Green
Write-Host "  Next: Settings > General > Hub address = $url ; Settings > Microsoft sign-in (Check sign-in setup)."
Write-Host "  Ask client IT to allow inbound TCP $Port on this VM from the migration VMs."
Write-Host "  For automatic updates from GitHub, run scripts\install-runner.ps1 next.`n"
