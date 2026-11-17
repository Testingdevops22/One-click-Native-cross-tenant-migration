# Setup guides

## Microsoft sign-in for the hub (Entra ID)

1. Entra admin center > App registrations > New registration. Name "One-Click Migration". Single tenant (your organisation).
2. Platform: **Web**. Redirect URI: `https://<hub-address>:4370/auth/callback` (for a local test: `http://localhost:4370/auth/callback`).
3. Certificates & secrets > New client secret. Put it in the hub's environment variable `OC_AUTH_SECRET` (never in a file).
4. App roles > Create three roles, allowed member type Users/Groups, values exactly: `Migration.Manager`, `Migration.Lead`, `Migration.Engineer`.
5. Enterprise applications > One-Click Migration > Users and groups: assign your people (or groups) to the right role. Set "Assignment required" to Yes so only assigned people can sign in.
6. In the app: Settings > Microsoft sign-in: mode Entra ID, tenant ID, client ID, redirect URI. Restart the hub.
7. Serve HTTPS for anything beyond localhost: set `OC_TLS_PFX` (path to a .pfx) and `OC_TLS_PASS`, and `OC_HOST=0.0.0.0`.

Every sign-in, sign-out, phase run, approval, download and upload is recorded with the person and time. Leads and managers see their team live on the Team page and get an evening summary.

## Teams alerts (Workflows webhook)

Office 365 connectors (the old Incoming Webhook) stopped working in Teams in May 2026. Use Workflows:

1. In Teams, open the channel, select ••• (More options) > Workflows.
2. Pick the template **Send webhook alerts to a channel** (also called "Post to a channel when a webhook request is received").
3. Name it "One-Click Migration", choose the team and channel, then Add workflow.
4. Copy the URL shown at the end. Treat it like a password: anyone with it can post to the channel.
5. In the app: Settings > Teams alerts: tick "Post alerts to Teams", paste the URL in "Team channel" (and a second one for a managers channel if you want overdue and summary alerts separate). Save, then "Send a test to Teams".

The app posts an Adaptive Card (title, text, facts, "Open in One-Click" button). If your tenant blocks Workflows, use email alerts and add the channel's email address as a recipient.

## Email alerts (Microsoft Graph)

1. App registration (can be a second app): API permissions > Microsoft Graph > Application > **Mail.Send** > Grant admin consent.
2. Limit it to one sender mailbox (Exchange RBAC for Applications, or an application access policy), for example `migration-alerts@company.com`.
3. Client secret in the env var named in Settings (default `OC_MAIL_SECRET`).
4. Settings > Email alerts: sender mailbox, tenant ID, client ID. Save, then "Send a test email to me".

Reports go out as CSV attachments with the same file names as the team scripts. Which events go to Teams and which to email: Settings > Which alert goes where.

## Parallel workers (certificate sign-in)

Worker 1 always uses the engineer's own sign-in. Workers 2 to N need app-only sign-in, because N interactive sign-ins per task do not scale.

1. In each tenant (source and target), an app registration with API permission **Office 365 Exchange Online > Exchange.ManageAsApp** (application) and **Microsoft Graph > User.Read.All** (application), admin consented.
2. Give the app's service principal the Exchange role it needs (for example Exchange Recipient Administrator) in Entra roles.
3. Upload a certificate's public key to the app; install the certificate with private key in the hub's certificate store (CurrentUser\My of the account that runs the hub).
4. Settings > Parallel workers: App ID, certificate thumbprint, source organisation (contoso.onmicrosoft.com) and target organisation.
5. On a wave, pick Workers 2, 4, 6 or 8. Without step 4 the app quietly uses 1 worker.

Check in the lab first that the migration cmdlets you need (Get-MigrationUserStatistics, Remove-MigrationUser, New-MigrationBatch) are allowed with app-only sign-in in your tenant. SharePoint steps run with 1 worker unless the SharePoint module on the hub supports certificate sign-in.
Starting points: 4 to 6 Exchange workers per tenant; back off on throttling (HTTP 429, "server busy").

## Tenant sign-in for engineers (device code)

The hub runs PowerShell, so an engineer working from their own laptop signs in to the source and target tenants with a device code: press "Source: sign in" on the wave, the code appears in the app, open https://microsoft.com/devicelogin and enter it. If Conditional Access blocks the device code flow, run the hub on a jump box the engineer can log on to and choose "Browser on the hub" in the wave settings.

## Connect Claude (MCP)

The hub is an MCP server at `/mcp`. Tools: whoami, list_waves, wave_status, todays_plan, team_status, recent_activity, get_report, find_user, explain_rule, search_docs, calendar, phase_plan, assign_phase. Claude cannot run PowerShell or approve a gate.

**Claude Desktop** (works now):
1. AI PM > Create my token (shown once).
2. Edit `claude_desktop_config.json` (Claude > Settings > Developer > Edit config) and add the snippet the app shows: command `node`, argument the path to `tools/mcp-stdio.js` in the app folder, env `OC_HUB` (hub address) and `OC_TOKEN`.
3. Restart Claude Desktop. Ask "what is due today in the migration hub?".

**claude.ai custom connector:** needs the hub on a public HTTPS address. The URL can carry the token: `https://<public-hub>/mcp?token=<your token>`. Keep that URL private. A proper OAuth sign-in for connectors is a later step.

**In-app AI PM:** works without any key (built-in answers from live data and these docs). With an Anthropic API key in the env var named in Settings > AI PM, Claude answers with the same tools.

## Runbook template (later)

Save the client runbook as `config/runbook-template.xlsx`, describe in `config/runbook-map.json` which cell each task's status, result, person, date and screenshot go to, and set `_placeholder` to false. Until then the Evidence tab gives an evidence workbook (.xlsx) and a printable evidence pack with screenshots.
