<#
  One-Click Migration v2 - connects the hub VM to GitHub so every push to "main" deploys automatically.
  Installs a GitHub Actions self-hosted runner for this repo, as the current user (no admin, no Windows service).
  The runner only calls OUT to github.com over HTTPS; nothing is opened on the VM.
    1. GitHub > the repo > Settings > Actions > Runners > New self-hosted runner > Windows: copy the token shown there.
    2. powershell -ExecutionPolicy Bypass -File .\scripts\install-runner.ps1 -Repo Testingdevops22/one-click-migration -Token <token>
  The token is single-use and expires after one hour.
#>
param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Token, [string]$Base = 'C:\OneClick')
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dir = Join-Path $Base 'runner'; New-Item -ItemType Directory -Force -Path $dir | Out-Null
if (-not (Test-Path (Join-Path $dir 'config.cmd'))) {
  $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/actions/runner/releases/latest' -UseBasicParsing
  $ver = "$($rel.tag_name)".TrimStart('v')
  $zip = Join-Path $dir "actions-runner-win-x64-$ver.zip"
  Write-Host "> Downloading the GitHub Actions runner $ver" -ForegroundColor Cyan
  Invoke-WebRequest -Uri "https://github.com/actions/runner/releases/download/v$ver/actions-runner-win-x64-$ver.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive -Path $zip -DestinationPath $dir -Force; Remove-Item $zip -Force
}
Push-Location $dir
try { & .\config.cmd --unattended --url "https://github.com/$Repo" --token $Token --name "oc-hub-$($env:COMPUTERNAME)" --labels 'oc-hub' --work '_work' --replace } finally { Pop-Location }
if ($LASTEXITCODE) { throw 'Runner registration failed: create a fresh token in GitHub and try again.' }
$startup = [Environment]::GetFolderPath('Startup')
"@echo off`r`ncd /d `"$dir`"`r`nstart `"OneClick GitHub runner`" /min run.cmd" | Set-Content -Path (Join-Path $startup 'OneClick GitHub runner.cmd') -Encoding ASCII
Start-Process -FilePath (Join-Path $dir 'run.cmd') -WorkingDirectory $dir -WindowStyle Minimized
Write-Host "`n  Runner 'oc-hub-$($env:COMPUTERNAME)' is online. Pushes to main now deploy to this VM." -ForegroundColor Green
Write-Host "  It starts again when you sign in to this VM (Startup folder). If the VM is off, the deploy waits until it is back.`n"
