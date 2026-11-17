#!/usr/bin/env bash
# One-Click Migration v2 - macOS / Linux launcher. Demo mode works anywhere.
# Live runs belong on the Windows hub: the SharePoint Online module used for OneDrive is Windows-only.
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js 18+ is required: https://nodejs.org"; exit 1; }
command -v pwsh >/dev/null || echo "Note: PowerShell 7 not found - demo waves only. (macOS: brew install --cask powershell)"
OC_PORT="${OC_PORT:-4370}" node server.js
