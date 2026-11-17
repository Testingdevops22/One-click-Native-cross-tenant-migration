# One-Click Migration v2: team hub

One web app for the whole migration team. Engineers sign in with Microsoft, work each wave phase by phase (T-14, T-10, T-4, T-3, T-0), and the lead and manager watch it happen live. PowerShell runs on the hub, in parallel where it helps. Reports stay inside the app and download with the team's file names. Alerts go to Teams and email. An AI project manager answers questions from live data and the team docs, and Claude can connect over MCP.

Zero npm dependencies. Node.js 18+. Live runs need Windows (PowerShell 7 + Windows PowerShell for the SharePoint module).

## Start

**Try it now (any machine, demo):** `./start.sh` (Mac) or `powershell -ExecutionPolicy Bypass -File .\start.ps1` (Windows), then open the address it prints (4370, or the next free port) and pick a person. The demo team is Anshul Khare (Project Manager), Himanshu (Solution Architect), Priyanshu Upadhyay (Sr. Engineer) and Poornima, Rohit, Anchal, Julie, Vikram, Roshan, Bhairavi. It has and four Contoso → Fabrikam waves placed so that **today** has a T-14, a T-10, a T-4 and a T-0 at once. Nothing connects to Microsoft 365.

**Hub for the team (Windows jump box):**
1. `start.ps1 -Modules` once (Node.js, PowerShell 7, Exchange, Graph 2.32.0, SharePoint, odmapi).
2. Register the app in Entra ID and set Settings > Microsoft sign-in (docs/10-setup-guides.md). Secret in env `OC_AUTH_SECRET`.
3. `start.ps1 -Team -Pfx C:\certs\hub.pfx` (password in env `OC_TLS_PASS`). Everyone opens `https://<hub>:4370`.
4. Settings: Teams Workflows webhook, email sender, reminder times, phase offsets, parallel certificate, approvals.
5. Fill `config/team.json` with everyone's work email before the first Entra start (or add people on the Team page).
6. Lead imports the batch list (Waves) and the programme schedule (Calendar); the plan appears on everyone's calendar.

## What is where

| Page | What it does |
|---|---|
| **Today** | Your work today and overdue; every phase due today across the team (the "chaos day" view); waves with their T-14 → T-0 timeline; team now; activity |
| **Waves → wave** | Phase tabs with dates. Each phase lists its tasks, what runs in parallel, gates, a live PowerShell terminal, "View PowerShell", charts and reports. Plus Users, Reports, Runbook evidence, Settings, Audit |
| **Calendar** | Month view built from each wave's T-0; assignee per phase; custom events; Outlook subscription (.ics) |
| **Team** | The tree (manager → lead → engineers) with live status, active minutes, due and overdue; sign-ins today; activity per person |
| **Reports** | Every report across waves; open, chart, filter, download CSV/Excel, per-status split, upload a corrected copy, send to the hierarchy |
| **AI PM** | Chat over live data and docs; Connect Claude (personal token, Claude Desktop config); knowledge base upload |
| **Settings** | Sign-in, Teams, email, alert routing, schedule, phase plan, parallel workers, approvals, AI, hub status |

## The phases

| Phase | Tasks |
|---|---|
| T-14 | **Build all mapping files** → PIM + connect → **[compatibility ‖ pre-flight + delegation export (parallel) ‖ OneDrive early look]** → report to hierarchy → preload batch (AutoStart) |
| T-10 | Connect → **[in-progress report (parallel) ‖ Quest preload slot]** → send report |
| T-4 | Connect → in-progress report → exception: approve skipped items **(approval)** → send report |
| T-3 | Connect → remove the business list **(approval)** |
| T-0 | Connect → rebuild mapping files → **[final in-progress ‖ pre-flight re-check + fresh delegations]** → review **(review)** → remove failed + invalid **(approval)** → cutover **(approval, monitors)** → **[re-apply delegations ‖ post-forwarding ‖ OneDrive provisioning check ‖ Proofpoint ‖ Palo]** → **[OneDrive native move + monitor (not provisioned) ‖ Quest ODM (provisioned)]** → ENP slot → wave report |

OneDrive routing is decided at T-0, after cutover: provisioned in the target → 3rd party (Quest ODM); not provisioned → 1st party native move and monitor. The T-14 early look only helps prepare Quest at T-10.

## Batch lists and the schedule

- **Waves › Import batch list:** upload the client list (CSV or Excel, e.g. `CLIENT-MASS046-1st.csv`). It is grouped by Migration Window and cut into sub-batches of 250 (the last one takes up to 300). One wave per sub-batch, each with its cutover window: Window 1 13:30 UTC on T-1 (INDIA), Window 2 19:00 UTC on T-1 (EU), Window 3 03:00 UTC on T-0 (AMERICAS). Rules in `config/batching.json`.
- **Calendar › Import schedule (Excel):** upload the programme calendar (tested on the client's *Calendar_Mass-Roll-out_Data_Services.xlsx*). It finds the header row (Batch, T-14 DG, T-10 MF, T-4 MF, T-3 DG, T-2, T-0), the status column (Completed / Cancelled / Delayed…) and the day-date column, and reads the team legend (DG = Data Governance, MF = Migration Factory) so each phase shows its owning team. Rules:
  - A batch listed twice (cancelled, then moved) is taken from its last row that is not cancelled; cancelled rows are skipped.
  - Each sub-batch keeps its window: Window 1 and 2 waves land the day before the sheet's T-0.
  - Rows dated in the past are skipped unless you tick **Include rows in the past**, so an old sheet never drags live waves backwards.
  - Batches not in the hub become planned waves; rows without a batch (Christmas, Domain Transfer, SP/Teams US window) become calendar events; T-2 shows as a milestone.
  - You see a preview first, and choose day/month or month/day when dates are ambiguous.

## Parallel

Each wave has a Workers setting (1 to 8). Users are split across that many PowerShell processes. Worker 1 is the engineer's own sign-in; workers 2 to N sign in app-only with the certificate in Settings > Parallel. Without it, tasks quietly run with 1 worker; parallel is never mandatory. Source and target checks, and the post-cutover tasks, run side by side regardless.

## Reports and files

Reports are stored as data in the hub (`data/waves/<id>/reports`), not as loose files. Download any report as CSV or Excel when needed; names and headers match the team scripts (`config/reports.json`, editable). Upload a corrected copy with the same headers and it replaces the data, recorded in the audit.

## Alerts

Teams: Workflows webhook ("Send webhook alerts to a channel"); the old Incoming Webhook connector no longer works. Email: Microsoft Graph sendMail from one sender mailbox. Events: phase done, step failed, waiting for approval, report sent, morning reminder per engineer, overdue (lead + manager), sign-in (optional), evening team summary. Everything also appears in the in-app bell.

## Plug-in slots (no code change)

- **Team scripts** (wave Settings): Quest preload, Quest finalise, Quest removals, delegation re-apply, endpoint script 1. Set a path and the task runs it headless with parameters.
- **Runbook template**: `config/runbook-template.xlsx` + `config/runbook-map.json`. Until then: evidence workbook and printable evidence pack (Evidence tab).
- **Batch splitting**: `config/batching.json` (size, overflow, window → region, country → region).
- **Report names**: `config/reports.json`. **Palo mapping columns**: same file.
- **Phases**: `lib/phases.js` (one object per task). **Rules**: `lib/rules.js`. **PowerShell**: `lib/ps.js`.
- **Knowledge base**: drop files in `docs/` (.md .txt .html .docx .xlsx .csv).

## Data and security

- `data/`: hub.json (settings), people.json (team tree), waves, activity.jsonl, notify.jsonl, sessions (hashed). Back it up.
- No secrets on disk: sign-in secret, mail secret, AI key and Proofpoint key are environment variables. Personal tokens are stored hashed.
- Every sign-in, action, approval (with the exact user list approved), download and upload is recorded. Engineers are told on screen that their activity is visible to their lead and manager.
- Rotate the credentials that were in the old scripts (Graph app secret, Proofpoint key, Okta client token).

## Not done yet / to test

- **Live test in a lab tenant** before any client wave. Every PowerShell body parses on PowerShell 7.4, and the parallel host was tested with real pwsh processes. The Microsoft 365 cmdlets themselves have not been run against a tenant from here.
- **App-only and migration cmdlets:** confirm in the lab that Get-MigrationUserStatistics / Remove-MigrationUser work under certificate sign-in before using more than 1 worker for those steps.
- **Quest ODM headless scripts, delegation script, runbook template:** slots are ready; waiting for the files.
- **claude.ai connector with OAuth:** Claude Desktop works now via `tools/mcp-stdio.js`.

## Team hosting, VMs and sign-in (v2.1)
- **Hub on a client VM**, started automatically: `scripts\install-hub.ps1` (HTTPS, C:\OneClick\app|data|logs, Startup shortcut, no admin).
- **Connect my VM (sub-hub)**: each engineer runs `start.ps1 -Agent -Hub https://<hub>:4370 -Key ...` on their own VM. Their PowerShell steps run there (own account, own sign-in pop-up); the VM only calls out to the hub. Team page shows who is connected.
- **Microsoft sign-in with each person's client account**: Settings > Microsoft sign-in > Check sign-in setup. Only Team members can sign in. Locked out: `start.ps1 -Live -PickPerson`.
- **GitHub**: private repo; push to `main` runs the checks (`.github/workflows/ci.yml`) then deploys to the hub VM through a self-hosted runner (`scripts\install-runner.ps1`, `.github/workflows/deploy.yml`).
- Tests: `node tests/auth.test.js`, `node tests/ps-parse.js`, `node tests/smoke.js`.
- Full guide: docs/30-hosting-and-sign-in.md
