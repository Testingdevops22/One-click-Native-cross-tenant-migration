# Phase plan (T-14 to T-0)

Every wave (sub-batch) has a T-0 (cutover) date. Phase dates are T-0 plus the offsets in Settings > Phase plan, unless the imported programme schedule gives a date for that phase. Moving T-0 moves the whole plan on the calendar and in reminders. Waves created from a batch list carry their cutover window (for example 13:30 UTC on T-1 for the APAC window).

Mapping files come first: T-14 step 1 builds every mapping file the later steps read, and T-0 rebuilds them for the users still in the wave.

Tasks marked [parallel] split the users across PowerShell workers. Tasks in the same group run at the same time. [approval] stops for a lead or manager; [review] runs then waits; [hand-off] runs a team script slot and waits for confirmation.

## T-14 Mapping files, pre-flight and preload

Build every mapping file first, then validate every user, export delegations, check OneDrive provisioning (read-only), tell the hierarchy who is invalid and why, then preload the valid users.

- **Build all mapping files**: First step of the wave. Checks the user map (blanks, duplicates, batch size, apostrophes) and writes every mapping file the later steps read: batch user list (pre-flight and in-progress), EXO batch import, OneDrive check input, identity map, Quest matching and collection, forwarding check, Proofpoint list, ENP and Palo. See the Mapping files tab.
- **Activate PIM roles and connect**: Graph selfActivate for the listed roles in both tenants, then Exchange Online and SharePoint Online. Roles that need the portal or an approver pause here. PowerShell: pim, connectExo, connectSpo.
- **SharePoint cross-tenant compatibility** [runs alongside other checks tasks]: Get-SPOCrossTenantCompatibilityStatus and the trust check, from both sides. PowerShell: compatibility.
- **Mailbox pre-flight (+ delegation export)** [parallel] [runs alongside other checks tasks]: Source: mailbox, holds, Exchange licence, eligibility group, statistics, Full Access / Send As / Send on Behalf. Target: MailUser, Exchange + T2T licence, ExchangeGuid, ArchiveGuid, ExternalEmailAddress, x500. Reads the batch user list mapping file. Source and target run at the same time; users are split across workers. Invalid users are excluded from the preload. PowerShell: groupMembers, preflightSource, preflightTarget.
- **OneDrive provisioning: early look (read-only)** [parallel] [runs alongside other checks tasks] [optional]: Early read-only look at who already has a target OneDrive, so Quest can be prepared at T-10. The deciding check runs again at T-0 after cutover. Never requests provisioning. PowerShell: odbCheck.
- **Send the pre-flight report to the hierarchy**: Posts the summary to Teams and emails ValidUsers / InvalidUsers / OneDrive routes to the lead and manager.
- **Preload: create the migration batch (AutoStart)**: Creates the batch from ValidUsers_EmailAddress with AutoStart and no auto-complete, so it syncs and waits for T-0. PowerShell: createBatch.

## T-10 In-progress report

Sync statistics for every user in the batch, split by status, sent to the hierarchy. Quest preload for provisioned OneDrives.

- **Activate PIM roles and connect**: Skipped if your sessions are already connected. PowerShell: pim, connectExo, connectSpo.
- **EXO in-progress report** [parallel] [runs alongside other work tasks]: Get-MigrationUserStatistics + Get-MoveRequestStatistics per user (target) and mailbox statistics (source), at the same time, split across workers. Same columns as the team script v3.0, with the per-status split fixed. PowerShell: inProgress, sourceStats.
- **Quest ODM preload (provisioned OneDrives)** [hand-off] [runs alongside other work tasks] [optional]: Runs the team Quest preload script headless (path in wave Settings > Team scripts). Until that script is plugged in, it prepares the matching and collection files and waits for you to confirm Quest is done. PowerShell: teamScript.
- **Send the in-progress report**: Teams card + email with the report attached.

## T-4 In-progress report and fixes

Second in-progress report. Users stuck on NeedsApproval can be approved (with sign-off). Pre-flight can be re-run to catch changes.

- **Activate PIM roles and connect**: Skipped if your sessions are already connected. PowerShell: pim, connectExo, connectSpo.
- **EXO in-progress report** [parallel]: Same as T-10. PowerShell: inProgress, sourceStats.
- **Exception: approve skipped items** [approval] [parallel] [optional]: Only for users stuck on NeedsApproval. Accepts the loss of the skipped items, then sets CompleteAfter 1. Needs sign-off. PowerShell: approveSkipped.
- **Send the in-progress report**: Teams card + email with the report attached.

## T-3 Business removal list

Upload the T-3 removal list from the business, approve it, and the users are removed from the batch (and from the Quest collection when that script is plugged in).

- **Activate PIM roles and connect**: Skipped if your sessions are already connected. PowerShell: pim, connectExo.
- **Remove the business removal list** [approval] [parallel]: Users on the uploaded T-3 list (Users tab > Removal list) are removed with Remove-MigrationUser and written to the REMOVE file with the reason. PowerShell: removeMigrationUsers.

## T-0 Cutover day

Mapping files for today, then in-progress and pre-flight side by side, review, removals and cutover (both need approval). After cutover: delegations, forwarding, OneDrive provisioning check, Proofpoint and Palo side by side; then OneDrive native move (not provisioned) and Quest (provisioned).

- **Activate PIM roles and connect**: Activates the roles for the day and connects all four sessions. PowerShell: pim, connectExo, connectSpo.
- **Rebuild mapping files for today**: Rebuilds every mapping file for the users still in the wave, so the in-progress, pre-flight, OneDrive, forwarding, Proofpoint and Palo steps read today's list.
- **Final in-progress report** [parallel] [runs alongside other precheck tasks]: Last in-progress report: who is Synced, who Failed, who needs approval. PowerShell: inProgress, sourceStats.
- **Pre-flight re-check (+ fresh delegation export)** [parallel] [runs alongside other precheck tasks]: Runs pre-flight again on today's users at the same time as the in-progress report: valid and invalid users with reasons, and a fresh Full Access / Send As / Send on Behalf export used to re-apply delegations after cutover. Invalid users go to the removal list; nobody is excluded silently. PowerShell: groupMembers, preflightSource, preflightTarget.
- **Review in-progress and pre-flight** [review]: Both reports side by side: failed in sync, invalid in pre-flight, delegations exported. Review, then continue to removals.
- **Remove failed and invalid users** [approval] [parallel]: Users that failed in the in-progress report or are invalid in the T-0 pre-flight are removed from the batch and listed for remediation (REMOVE file), after a lead or manager approves. PowerShell: removeMigrationUsers.
- **Mailbox cutover** [approval]: Complete-MigrationBatch after your approval, then checks every user until Completed or Failed, and writes the cutover report. PowerShell: completeBatch, inProgress.
- **Re-apply delegations in the target** [parallel] [runs alongside other post tasks]: Takes Full Access / Send As / Send on Behalf from the pre-flight export, maps both sides to target addresses, applies and reads back. Uses the team delegation script instead when its path is set. PowerShell: reapplyDelegations.
- **Post-forwarding check** [parallel] [runs alongside other post tasks]: Each migrated source MailUser must forward (ExternalEmailAddress) to its target address. PowerShell: forwardingCheck.
- **OneDrive provisioning check (decides the route)** [parallel] [runs alongside other post tasks]: Read-only, for the mailboxes that completed: provisioned in the target -> 3rd party (Quest ODM); not provisioned -> 1st party (native move and monitor). Writes the Quest matching and collection files for the provisioned users. PowerShell: odbCheck.
- **Proofpoint check** [runs alongside other post tasks] [optional]: Sends the migrated users to the Okta / IDM workflow. Endpoint and key come from environment variables, never stored.
- **Palo mapping file** [runs alongside other post tasks]: Builds the Palo mapping file for the migrated users from the master map (columns in config/reports.json > palo.mapping). View it, download it, or upload a corrected copy.
- **OneDrive 1st party: native move and monitor** [runs alongside other odb tasks]: For users NOT provisioned in the target: uploads the identity map, starts Start-SPOCrossTenantUserContentMove, and checks until each is Success or Failed. Writes the ODB report and the ODBFIX list. PowerShell: odbUploadMap, odbStartMoves, odbMoveState.
- **OneDrive 3rd party: Quest ODM finalise** [hand-off] [runs alongside other odb tasks] [optional]: For users already provisioned in the target: runs the team Quest finalise script headless (wave Settings > Team scripts) and waits for you to confirm. The matching files are ready under Reports. PowerShell: teamScript.
- **Endpoint (ENP): groups, devices, DUA switch, group removal** [hand-off] [optional]: The ENP input file is ready (Reports > ENP input). Runs the team endpoint script 1 headless when its path is set (it chains 2 to 4); confirm here when done. PowerShell: teamScript.
- **Wave report and runbook evidence**: Final wave summary (Teams + email to the hierarchy) and the runbook evidence pack.

