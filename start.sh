#!/usr/bin/env bash
# One-Click Migration v2 - macOS / Linux launcher.
#   ./start.sh                         demo (sample team and waves, nothing touches a tenant)
#   ./start.sh live                    live mode: real team, no sample waves, data in ./data-live
#   ./start.sh live pick               live mode with the person picker forced back on (if Microsoft sign-in locks you out)
#   ./start.sh agent <hub-url> <key>   sub-hub agent: run YOUR PowerShell steps on this machine for the hub
# Microsoft sign-in on a Mac: open http://localhost:4370 (not 127.0.0.1) and register http://localhost:4370/auth/callback.
# Secrets come from environment variables only, e.g.  export OC_AUTH_SECRET='...'  before starting.
# Note: the SharePoint Online module (OneDrive steps) is Windows-only; Exchange and Graph steps run on a Mac with PowerShell 7.
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js 18+ is required: https://nodejs.org (or: brew install node)"; exit 1; }
HAVE_PWSH=1; command -v pwsh >/dev/null || HAVE_PWSH=0
case "${1:-demo}" in
  agent)
    [ -n "$2" ] && [ -n "$3" ] || { echo "Usage: ./start.sh agent <hub-url> <key>   (key: hub > Team > Connect my VM)"; exit 1; }
    [ "$HAVE_PWSH" = 1 ] || { echo "PowerShell 7 is needed for the agent: brew install --cask powershell"; exit 1; }
    shift; HUB="$1"; KEY="$2"; shift 2
    exec node agent.js --hub "$HUB" --key "$KEY" "$@" ;;
  live)
    [ "$HAVE_PWSH" = 1 ] || echo "Note: PowerShell 7 not found - live steps need it here or a connected VM (brew install --cask powershell)."
    export OC_LIVE=1 OC_DATA="${OC_DATA:-$PWD/data-live}"
    [ "$2" = "pick" ] && export OC_SIGNIN=pick
    echo "LIVE mode: data in $OC_DATA"
    OC_PORT="${OC_PORT:-4370}" exec node server.js ;;
  demo|*)
    [ "$HAVE_PWSH" = 1 ] || echo "Note: PowerShell 7 not found - demo waves only. (macOS: brew install --cask powershell)"
    OC_PORT="${OC_PORT:-4370}" exec node server.js ;;
esac
