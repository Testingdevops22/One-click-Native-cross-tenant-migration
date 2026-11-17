# Hosting the hub, connecting VMs, Microsoft sign-in and GitHub deployment

## The picture
- **Hub**: one client VM runs the app for everyone (https://<hub-vm>:4370). Team, live status, calendar, reports, approvals.
- **Sub-hub agents**: each engineer's own client VM connects OUT to the hub with "Connect my VM". That engineer's PowerShell steps then run on their own VM, with their own account and sign-in pop-up, and the terminal, reports and status stream back to the hub.
- **GitHub**: the code lives in a private repo. Every push to `main` is checked on GitHub, then deployed to the hub VM by a self-hosted runner on that VM. Data on the VM is never touched by a deployment.
- **Sign-in**: everyone signs in to the hub with their own client Microsoft account (Entra ID). Only people on the Team page can get in.

## 1. Set up the hub VM (once)
1. Copy the app to the VM (zip or `git clone`) and open PowerShell in that folder.
2. `powershell -ExecutionPolicy Bypass -File .\scripts\install-hub.ps1`
   - copies the app to C:\OneClick\app, data to C:\OneClick\data, logs to C:\OneClick\logs
   - sets up portable Node.js, PowerShell 7 and the modules (no admin)
   - creates a self-signed HTTPS certificate (or use `-Pfx` with the client's certificate)
   - adds "OneClick hub.cmd" to your Startup folder so the hub starts when you sign in, and starts it now
3. Ask client IT to allow **inbound TCP 4370** on the hub VM from the other migration VMs (needs admin).
4. From another VM: `Test-NetConnection <hub-vm> -Port 4370` must say `TcpTestSucceeded : True`.
5. Open https://<hub-vm>:4370, pick your name (sign-in is still the person picker), Settings > General > **Hub address** = that URL.

Keep the hub VM signed in and switched on during migration windows. If the client's VMs log off or shut down at night, ask for an exception for the hub VM.

## 2. Microsoft sign-in with each person's own client account
Done by the client's Entra admin (about 10 minutes):
1. Entra admin center > App registrations > New registration: "One-Click Migration hub", single tenant.
2. Redirect URI, platform **Web**: `https://<hub-vm>:4370/auth/callback` (Settings > Microsoft sign-in > **Check sign-in setup** shows the exact value).
3. Certificates & secrets > New client secret. On the hub VM: `[Environment]::SetEnvironmentVariable('OC_AUTH_SECRET','<value>','User')`, then restart the hub (sign out and in, or close the "OneClick hub" window and run the Startup shortcut).
4. App roles: Migration.Manager, Migration.Lead, Migration.Engineer. Enterprise applications > the app > Properties: **Assignment required = Yes**; Users and groups: assign each person.
5. In the hub: Team page, add each person's client email (Edit person). People without an email are matched by full name on their first sign-in.
6. Settings > Microsoft sign-in: paste tenant ID and client ID, Save, **Check sign-in setup**, then Mode = Entra ID, Save.

Locked out? Start the hub with `start.ps1 -Live -PickPerson` (or add `$env:OC_SIGNIN='pick'` before hub-service) to get the person picker back.

What is checked at every sign-in: token signature (Microsoft keys), issuer, tenant, audience (this app), expiry, nonce (no replay), PKCE. Unknown and disabled people are refused. Every sign-in and sign-out is recorded for the manager.

## 3. Connect each engineer's VM (sub-hub)
1. On the engineer's VM: download the package from the hub (Team > Connect my VM > download), unzip, run `start.ps1 -Modules` once, stop it with Ctrl+C.
2. In the hub: Team > **Connect my VM** > Create my key. Copy the command it shows and run it on the VM:
   `powershell -ExecutionPolicy Bypass -File .\start.ps1 -Agent -Hub https://<hub-vm>:4370 -Key ocp_... -Insecure`
   (`-Insecure` only while the hub uses the self-signed certificate.)
3. The Team page shows "VM <name> connected", and the wave header shows "Runs on your VM". **Test where my steps run** confirms it.
4. Close the window to disconnect: the hub runs that person's steps itself again. A new key replaces the old one.

The agent key only works for the agent link: it cannot open the rest of the app.

## 4. GitHub: private repo and automatic deployment
1. Create a **private** repo (e.g. `Testingdevops22/one-click-migration`) and push this code (`main` branch).
2. On the hub VM: GitHub > repo > Settings > Actions > Runners > New self-hosted runner > Windows, copy the token, then
   `powershell -ExecutionPolicy Bypass -File C:\OneClick\app\scripts\install-runner.ps1 -Repo Testingdevops22/one-click-migration -Token <token>`
3. Optional: GitHub > Settings > Environments > `hub` > Required reviewers, so a lead approves every deployment.
4. From then on: push to `main` -> **CI** (syntax, PowerShell parse, sign-in tests, hub + agent smoke test) -> **Deploy to hub VM** (copy, restart, wait until the hub answers). Other branches only run CI.

Why not host the hub inside GitHub Actions: Actions machines are temporary (they stop after the job, at most a few hours) and cannot accept connections. Actions builds and deploys; the hub VM serves.

## Troubleshooting
- Agent says "Waiting for the hub ... certificate": add `-Insecure` or import C:\OneClick\cert\hub.cer into Trusted Root (current user) on the engineer VM.
- Agent cannot reach the hub at all: inbound TCP 4370 is not open on the hub VM, or the name does not resolve: try the hub VM's IP.
- Deploy job waits forever: the runner on the hub VM is offline (VM off or signed out). It continues when the runner comes back.
- Deploy fails "did not come back": see C:\OneClick\logs\hub.err.log.
- "not on the migration team": add that person's email on the Team page.
