# Team scripts and where they live in the app

## Mapping files (first step)

T-14 step 1 "Build all mapping files" writes, from the batch list: master list, batch user list (pre-flight and in-progress input, S-UserPrincipalName / S-Mail / T-UserPrincipalName / T-Mail), EXO batch import (EmailAddress), OneDrive check input, identity map, Quest matching and collection, post-forwarding input (09a), Proofpoint list, ENP and Palo. T-0 rebuilds them for the users still in the wave. Wave > Mapping files tab.

The app does not copy the team scripts. It rebuilds their logic as parallel-ready PowerShell bodies (lib/ps.js) and keeps the same report file names and headers (config/reports.json), so downstream steps and people see familiar files.

## Pre-flight: 04-EXO-Preflight-Checks.ps1 (v11.7.1)

App tasks: T-14 "Mailbox pre-flight (+ delegation export)" and T-0 "Pre-flight re-check (+ fresh delegation export)". At T-0 invalid users are not dropped silently: they go to the removal list for approval, and the fresh delegation export is what gets re-applied after cutover. Source and target run at the same time; users are split across workers. Graph licence detail per user; eligibility group read once in bulk.
Checks: source mailbox found, litigation hold, in-place holds, Exchange licence (shared mailboxes exempt), eligibility group, target is a MailUser, target Exchange licence, target EXCHANGEONLINE_T2TMBXMOVE licence, ExchangeGuid match, ExternalEmailAddress is a source address, LegacyExchangeDN present as x500. Extra app rules: ArchiveGuid, auto-expanding archive, duplicate rows, apostrophes, target already has a mailbox.
Files: CombinedResults.csv, ValidUsers.csv, InvalidUsers.csv, ValidUsers_EmailAddress.csv, MailboxStats.csv, FullAccessPermissions.csv, SendAsPermissions.csv, SendOnBehalfPermissions.csv. The original also wrote per-user folder statistics; the app leaves those out to save time.
Not carried over: Windows file dialog, Read-Host, Outlook COM email to the Teams channel address (alerts now go through the app).

## In-progress: 06a-EXO-InProgress-Report.ps1 (v3.0) and 08-EXO-Cutover-Report.ps1

App tasks: T-10 and T-4 "EXO in-progress report", T-0 "Final in-progress report" (runs alongside the T-0 pre-flight re-check), T-0 "Mailbox cutover" (monitoring). Source mailbox statistics and target migration statistics are pulled at the same time and joined.
File name: {date}-EXO-1ST-{batch}-{sub}-{region}.csv with the 28 columns of the original. The per-status split, commented out in the original, works: download per status from the report view (file name ..._Failed, ..._Synced...).

## Exception: 06b-EXO-Approve-Skipped-Items-EXCEPTION.ps1

App task: T-4 "Exception: approve skipped items" [approval]. Only users whose status shows NeedsApproval are listed; a lead or manager approves; the app runs Set-MigrationUser -ApproveSkippedItems. Report: ApprovalFix_Report_{date}.csv.

## Preload: 05-EXO-Create-Migration-Batches.ps1

App task: T-14 "Preload: create the migration batch (AutoStart)". New-MigrationBatch with AutoStart and no auto-complete, after Test-MigrationServerAvailability. Batch name {date}-EXO-1ST-{batch}-{sub}-{region}, date = T-14.

## Removals: 07a / 07b / 07c

T-3 "Remove the business removal list" [approval] and T-0 "Remove failed and invalid users" [approval]. Remove-MigrationUser per user, in parallel. REMOVE file: {date}-EXO-1ST-{batch}-{sub}-{region}-REMOVE.csv. Quest removals: plug the team script into wave Settings > Team scripts > Quest removals.

## OneDrive: 10a provisioning, 10b identity map, 10c start, 10d monitor

T-14 "OneDrive provisioning check (read-only)": Get-SPOSite on the source and target personal site URLs. It never runs Request-SPOPersonalSite (the original did). Routing: provisioned in the target -> 3rd party (Quest ODM); not provisioned -> 1st party native move; no source OneDrive -> nothing to move. Files: OneDriveProvisioningResults.csv, AccountMatchingUpnSample.csv and AccountMatching_Collection.csv for the provisioned users.
T-0 "OneDrive 1st party: native move and monitor": identity map (IdentityMap-...csv, columns User, Source Tenant ID, SourceUserPrincipalName, TargetUserPrincipalName, Source Email Address, UserType RegularUser), Add-SPOTenantIdentityMap, Start-SPOCrossTenantUserContentMove, then Get-SPOCrossTenantUserContentMoveState until Success or Failed. Files: {date}-ODB-1ST-...csv and -ODBFIX.csv.

## Quest ODM (3rd party)

Slots in wave Settings > Team scripts: Quest ODM preload (T-10), Quest ODM finalise (T-0), Quest removals (T-3). When a path is set the app runs the script headless with parameters Collection and Users; it must not prompt. Until then the task prepares the files and waits for "Team script finished: continue".

## Delegations re-apply

T-0 "Re-apply delegations in the target": uses the pre-flight export (Full Access, Send As, Send on Behalf), maps owner and delegate to target addresses, applies with Add-MailboxPermission / Add-RecipientPermission / Set-Mailbox -GrantSendOnBehalfTo and reads each back. Delegates not in the map are listed, never guessed. If the team delegation script path is set, it runs instead (parameter Rows).

## Post-cutover: 09a / 09b / 09c

T-0 "Post-forwarding check": each completed source MailUser's ExternalEmailAddress must be the target address (or alias@deliveryDomain). File ForwardingCheck-...csv. Runs alongside delegations, OneDrive, Proofpoint and the Palo mapping file.
Proofpoint: POST to the Okta Workflows endpoint from env PROOFPOINT_ENDPOINT and PROOFPOINT_API_KEY.

## Palo mapping file

T-0 "Palo mapping file": columns from config/reports.json > palo.mapping.columns (default SourceUPN, TargetUPN, SourceSMTP, TargetSMTP, Region, MigrationState). View, download, or upload a corrected copy with the same headers.

## Endpoint (ENP): 12 / 13 folders

T-0 "Endpoint (ENP)" [hand-off]: the ENP input file ({date}-EXO-1ST-... with MigrationState, S-UserPrincipalName, T-UserPrincipalName) is under Reports. Set the endpoint script 1 path to run it headless (it chains scripts 2 to 4).

## PIM: 03-PIM-Activation-LEGACY-AzureAD.ps1

Replaced: every phase starts with "Activate PIM roles and connect", which uses Graph roleAssignmentScheduleRequests selfActivate (the AzureAD cmdlets are retired). Roles that need the portal, MFA or an approver pause the task.
