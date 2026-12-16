'use strict';
/* PowerShell bodies for every task. Each runs inside a long-lived session (scripts/host.ps1) and receives $P (from JSON).
   Rules: never prompt, never open a file picker, never write a secret to disk, return results with OC-Result, progress with OC-Log.
   Parallel: every per-user body accepts $P.users (or $P.rows) as a CHUNK, so the runner can split a batch across N workers.
   Workers after the first sign in app-only with a certificate (connectWorker) because N interactive sign-ins do not scale.
   Columns mirror the team scripts so downloaded files keep the same headers:
     04 pre-flight v11.7.1 (CombinedResults / ValidUsers / InvalidUsers / MailboxStats / *Permissions)
     06a in-progress v3.0 and 08 cutover v3.0, 10a provisioning (read-only here), 10c/10d native OneDrive move, 09b forwarding. */

const wrap = (params, body) => `$P = ConvertFrom-Json @'\n${JSON.stringify(params ?? {})}\n'@\n${body}`;

/* ---------- interactive sign-in (Graph) for the engineer's own session ---------- */
const signIn = `
Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
$g = @{ Scopes = @($P.scopes); NoWelcome = $true; ContextScope = 'Process' }
if ($P.tenant) { $g.TenantId = $P.tenant }
if ($P.device) { $g.UseDeviceCode = $true }
# the device-code message comes back as pipeline output: pass it on so the hub can show the code
Connect-MgGraph @g | ForEach-Object { if ($_ -is [string]) { OC-Log $_ } }
$ctx = Get-MgContext
$org = Invoke-MgGraphRequest -Method GET -Uri '/v1.0/organization?$select=id,displayName,verifiedDomains'
$o = $org.value | Select-Object -First 1
OC-Result @{ account = $ctx.Account; tenantId = $ctx.TenantId; tenantName = $o.displayName
  domains = @($o.verifiedDomains | ForEach-Object { $_.name }); graphVersion = (Get-Module Microsoft.Graph.Authentication).Version.ToString() }
`;

/* ---------- parallel worker: app-only certificate sign-in (Exchange + Graph) ---------- */
const connectWorker = `
Import-Module ExchangeOnlineManagement -ErrorAction Stop
Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
Connect-ExchangeOnline -AppId $P.appId -CertificateThumbprint $P.thumb -Organization $P.org -ShowBanner:$false -ErrorAction Stop
if ($P.tenantId) { Connect-MgGraph -ClientId $P.appId -TenantId $P.tenantId -CertificateThumbprint $P.thumb -NoWelcome -ContextScope Process -ErrorAction Stop | Out-Null }
OC-Log "Worker connected app-only to $($P.org)"
OC-Result @{ ok = $true; org = $P.org }
`;

/* ---------- PIM: read-only status of the signed-in admin's roles (Graph) ---------- */
const pimStatus = `
$me = Invoke-MgGraphRequest -Method GET -Uri '/v1.0/me?$select=id'
$uid = $me.id
$elig = @((Invoke-MgGraphRequest -Method GET -Uri "/v1.0/roleManagement/directory/roleEligibilityScheduleInstances?\`$filter=principalId eq '$uid'&\`$expand=roleDefinition").value)
$act  = @((Invoke-MgGraphRequest -Method GET -Uri "/v1.0/roleManagement/directory/roleAssignmentScheduleInstances?\`$filter=principalId eq '$uid'&\`$expand=roleDefinition").value)
$out = @()
foreach ($a in $act) { $out += @{ role = [string]$a.roleDefinition.displayName; state = 'active'; start = [string]$a.startDateTime; until = [string]$a.endDateTime; permanent = (-not $a.endDateTime) } }
foreach ($e in $elig) { $n = [string]$e.roleDefinition.displayName; if (-not ($out | Where-Object { $_.role -eq $n })) { $out += @{ role = $n; state = 'eligible' } } }
OC-Log "PIM: $(@($act).Count) active, $(@($elig).Count) eligible"
OC-Result @{ roles = $out }
`;

/* ---------- PIM: self-activate eligible roles (Graph) ---------- */
const pim = `
$me = Invoke-MgGraphRequest -Method GET -Uri '/v1.0/me?$select=id,userPrincipalName'
$uid = $me.id
$elig = (Invoke-MgGraphRequest -Method GET -Uri "/v1.0/roleManagement/directory/roleEligibilityScheduleInstances?\`$filter=principalId eq '$uid'&\`$expand=roleDefinition").value
$act  = (Invoke-MgGraphRequest -Method GET -Uri "/v1.0/roleManagement/directory/roleAssignmentScheduleInstances?\`$filter=principalId eq '$uid'&\`$expand=roleDefinition").value
$out = @()
foreach ($name in @($P.roles)) {
  $a = $act | Where-Object { $_.roleDefinition.displayName -eq $name } | Select-Object -First 1
  if ($a) { $out += @{ role = $name; state = 'active'; start = [string]$a.startDateTime; until = [string]$a.endDateTime }; OC-Log "Already active: $name (until $($a.endDateTime))"; continue }
  $e = $elig | Where-Object { $_.roleDefinition.displayName -eq $name } | Select-Object -First 1
  if (-not $e) { $out += @{ role = $name; state = 'not-eligible' }; OC-Log "Not eligible: $name"; continue }
  $body = @{ action = 'selfActivate'; principalId = $uid; roleDefinitionId = $e.roleDefinitionId; directoryScopeId = $e.directoryScopeId
    justification = [string]$P.justification
    scheduleInfo = @{ startDateTime = (Get-Date).ToUniversalTime().ToString('o'); expiration = @{ type = 'afterDuration'; duration = "PT$([int]$P.hours)H" } } }
  if ($P.ticket) { $body.ticketInfo = @{ ticketNumber = [string]$P.ticket; ticketSystem = 'Change' } }
  try {
    $r = Invoke-MgGraphRequest -Method POST -Uri '/v1.0/roleManagement/directory/roleAssignmentScheduleRequests' -Body ($body | ConvertTo-Json -Depth 6) -ContentType 'application/json'
    $st = if ($r.status -match 'Pending') { 'pending-approval' } else { 'activated' }
    $out += @{ role = $name; state = $st; requestId = $r.id; status = $r.status; hours = [int]$P.hours }; OC-Log "$name -> $($r.status) for $([int]$P.hours)h"
  } catch {
    $m = $_.Exception.Message
    $st = if ($m -match 'Acrs|AuthenticationContext|claims') { 'needs-portal' } elseif ($m -match 'MFA|multifactor') { 'needs-mfa' } elseif ($m -match 'Ticket') { 'needs-ticket' } else { 'failed' }
    $out += @{ role = $name; state = $st; message = $m }; OC-Log "$name -> $st : $m"
  }
}
OC-Result @{ roles = $out }
`;

const connectExo = `
Import-Module ExchangeOnlineManagement -ErrorAction Stop
$c = @{ ShowBanner = $false }
if ($P.upn) { $c.UserPrincipalName = $P.upn }
if ($P.device) { $c.Device = $true } elseif ((Get-Command Connect-ExchangeOnline).Parameters.ContainsKey('DisableWAM')) { $c.DisableWAM = $true }
Connect-ExchangeOnline @c
$ci = Get-ConnectionInformation | Where-Object { $_.State -eq 'Connected' } | Select-Object -Last 1
OC-Result @{ exo = $true; account = $ci.UserPrincipalName; tenantId = [string]$ci.TenantID }
`;
const connectSpo = `
Import-Module Microsoft.Online.SharePoint.PowerShell -DisableNameChecking -ErrorAction Stop
$c = @{ Url = $P.adminUrl }
if ($P.appId -and $P.thumb -and (Get-Command Connect-SPOService).Parameters.ContainsKey('CertificateThumbprint')) { $c.ClientId = $P.appId; $c.CertificateThumbprint = $P.thumb; $c.TenantId = $P.tenantId }
Connect-SPOService @c
OC-Result @{ spo = $true; adminUrl = $P.adminUrl }
`;

/* ---------- compatibility + trust (SharePoint) ---------- */
const compatibility = `
$c = Get-SPOCrossTenantCompatibilityStatus -PartnerCrossTenantHostURL $P.partnerHost
$status = if ($c.CompatibilityStatus) { [string]$c.CompatibilityStatus } else { ($c | Out-String).Trim() }
$trust = $null
try { $v = Verify-SPOCrossTenantRelationship -Scenario MnA -PartnerRole $P.partnerRole -PartnerCrossTenantHostUrl $P.partnerHost; $trust = [string]$v.Value } catch { $trust = 'Error: ' + $_.Exception.Message }
OC-Log "Compatibility: $status  Trust: $trust"
OC-Result @{ compatibility = $status; trust = $trust }
`;

/* ---------- pre-flight: eligibility group, one bulk call ---------- */
const groupMembers = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$m = @(Get-DistributionGroupMember -Identity $P.group -ResultSize Unlimited -ErrorAction Stop)
$set = @()
foreach ($x in $m) { foreach ($v in @($x.PrimarySmtpAddress, $x.WindowsLiveID)) { if ($v) { $set += ([string]$v).ToLower() } } }
OC-Log "Eligibility group members: $($m.Count)"
OC-Result @{ members = @($set | Sort-Object -Unique) }
`;

/* ---------- pre-flight: source (per chunk). Mailbox, stats, holds, licence, delegations, forwarding ---------- */
const preflightSource = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @(); $perm = @()
$skip = '^(NT AUTHORITY|S-1-5-|SELF$)'
$haveGraph = [bool](Get-Command Invoke-MgGraphRequest -ErrorAction SilentlyContinue) -and [bool](Get-MgContext -ErrorAction SilentlyContinue)
$cache = @{}
function Resolve-Addr($v) { $k = [string]$v; if ($cache.ContainsKey($k)) { return $cache[$k] }; $r = $k; try { $r = [string](Get-Recipient -Identity $k -ErrorAction Stop).PrimarySmtpAddress } catch { }; $cache[$k] = $r; return $r }
foreach ($u in @($P.users)) {
  try {
    $m = Get-Mailbox -Identity $u -ErrorAction Stop
    $row = @{ u = $u; found = $true; name = [string]$m.DisplayName; type = [string]$m.RecipientTypeDetails; guid = [string]$m.ExchangeGuid; archiveGuid = [string]$m.ArchiveGuid
      archive = ([string]$m.ArchiveStatus -eq 'Active'); autoExpand = [bool]$m.AutoExpandingArchiveEnabled; ldn = [string]$m.LegacyExchangeDN
      addresses = @($m.EmailAddresses | ForEach-Object { [string]$_ }); lit = [bool]$m.LitigationHoldEnabled; holds = @($m.InPlaceHolds | ForEach-Object { [string]$_ })
      delayHold = [bool]$m.DelayHoldApplied; primary = [string]$m.PrimarySmtpAddress; fwdSmtp = [string]$m.ForwardingSmtpAddress; fwd = [string]$m.ForwardingAddress
      deliverAndFwd = [bool]$m.DeliverToMailboxAndForward; sendOnBehalf = @($m.GrantSendOnBehalfTo | ForEach-Object { [string]$_ }) }
    try { $s = Get-EXOMailboxStatistics -Identity $u -ErrorAction Stop
      $row.size = [string]$s.TotalItemSize; $row.deletedSize = [string]$s.TotalDeletedItemSize; $row.items = $s.ItemCount; $row.deletedItems = $s.DeletedItemCount; $row.mailboxGuid = [string]$s.MailboxGuid
      if ([string]$s.TotalItemSize -match '\\(([\\d,]+) bytes\\)') { $row.bytes = [int64]($Matches[1] -replace ',','') } } catch { $row.statsError = $_.Exception.Message }
    if ($haveGraph) { try { $lic = Invoke-MgGraphRequest -Method GET -Uri "/v1.0/users/$u/licenseDetails"
      $row.skus = @($lic.value | ForEach-Object { $_.skuPartNumber })
      $row.exchangePlan = [bool](@($lic.value | ForEach-Object { $_.servicePlans }) | Where-Object { $_.servicePlanName -match 'EXCHANGE_S_' -and $_.provisioningStatus -eq 'Success' }) } catch { $row.licenseError = $_.Exception.Message } }
    if ($P.delegations) {
      Get-MailboxPermission -Identity $u -ErrorAction SilentlyContinue | Where-Object { -not $_.IsInherited -and ($_.AccessRights -contains 'FullAccess') -and ([string]$_.User -notmatch $skip) } | ForEach-Object { $perm += @{ owner = $u; delegate = (Resolve-Addr $_.User); right = 'FullAccess' } }
      Get-RecipientPermission -Identity $u -AccessRights SendAs -ErrorAction SilentlyContinue | Where-Object { -not $_.IsInherited -and ([string]$_.Trustee -notmatch $skip) } | ForEach-Object { $perm += @{ owner = $u; delegate = (Resolve-Addr $_.Trustee); right = 'SendAs' } }
      foreach ($g in @($m.GrantSendOnBehalfTo)) { $perm += @{ owner = $u; delegate = (Resolve-Addr $g); right = 'SendOnBehalf' } }
    }
    $rows += $row
  } catch { $rows += @{ u = $u; found = $false; error = $_.Exception.Message } }
}
OC-Log "Source mailboxes read: $($rows.Count); delegation rows: $($perm.Count)"
OC-Result @{ side = 'source'; rows = $rows; delegations = $perm }
`;

/* ---------- pre-flight: target (per chunk). MailUser, GUIDs, x500, external address, licences ---------- */
const preflightTarget = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
$haveGraph = [bool](Get-Command Invoke-MgGraphRequest -ErrorAction SilentlyContinue) -and [bool](Get-MgContext -ErrorAction SilentlyContinue)
foreach ($u in @($P.users)) {
  try {
    $r = Get-Recipient -Identity $u -ErrorAction Stop
    $row = @{ u = $u; found = $true; type = [string]$r.RecipientTypeDetails; primary = [string]$r.PrimarySmtpAddress }
    if ($r.RecipientTypeDetails -eq 'MailUser') {
      $mu = Get-MailUser -Identity $u -ErrorAction Stop
      $row.guid = [string]$mu.ExchangeGuid; $row.archiveGuid = [string]$mu.ArchiveGuid; $row.addresses = @($mu.EmailAddresses | ForEach-Object { [string]$_ })
      $row.external = ([string]$mu.ExternalEmailAddress) -replace '^(?i)smtp:', ''; $row.targetAddress = [string]$mu.ExternalEmailAddress
    }
    if ($haveGraph) { try { $lic = Invoke-MgGraphRequest -Method GET -Uri "/v1.0/users/$u/licenseDetails"
      $plans = @($lic.value | ForEach-Object { $_.servicePlans })
      $row.skus = @($lic.value | ForEach-Object { $_.skuPartNumber })
      $row.exchangePlan = [bool]($plans | Where-Object { $_.servicePlanName -match 'EXCHANGE_S_' -and $_.provisioningStatus -eq 'Success' })
      $row.t2tPlan = [bool]($plans | Where-Object { $_.servicePlanName -match 'EXCHANGEONLINE_T2TMBXMOVE' -and $_.provisioningStatus -eq 'Success' }) } catch { $row.licenseError = $_.Exception.Message } }
    $rows += $row
  } catch { $rows += @{ u = $u; found = $false; error = $_.Exception.Message } }
}
OC-Log "Target recipients read: $($rows.Count)"
OC-Result @{ side = 'target'; rows = $rows }
`;

/* ---------- create batch (preload) ---------- */
const createBatch = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$ep = Get-MigrationEndpoint -Identity $P.endpoint -ErrorAction Stop
OC-Log "Endpoint OK: $($ep.Identity)"
$t = Test-MigrationServerAvailability -Endpoint $P.endpoint -TestMailbox $P.testMailbox -ErrorAction Stop
OC-Log "Endpoint test: $($t.Result) $($t.Message)"
if ([string]$t.Result -ne 'Success') { throw "Migration endpoint test failed: $($t.Message)" }
$existing = Get-MigrationBatch -Identity $P.name -ErrorAction SilentlyContinue
if ($existing) { OC-Log "Batch already exists: $($P.name) ($($existing.Status)). Reusing it."; OC-Result @{ name = $P.name; reused = $true; status = [string]$existing.Status }; return }
$csv = "EmailAddress\`r\`n" + ((@($P.users)) -join "\`r\`n")
$b = @{ Name = $P.name; SourceEndpoint = $P.endpoint; CSVData = [System.Text.Encoding]::UTF8.GetBytes($csv); TargetDeliveryDomain = $P.deliveryDomain; AutoStart = $true; ErrorAction = 'Stop' }
if ($P.notify) { $b.NotificationEmails = @($P.notify) }
$nb = New-MigrationBatch @b
OC-Log "Batch created: $($nb.Identity) with $(@($P.users).Count) users"
OC-Result @{ name = [string]$nb.Identity; status = [string]$nb.Status }
`;

/* ---------- in-progress / cutover report rows (per chunk), same columns as 06a / 08 v3.0 ---------- */
const inProgress = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
$ids = @($P.users)
if (-not $ids.Count -and $P.batch) { $ids = @(Get-MigrationUser -BatchId $P.batch -ResultSize Unlimited | ForEach-Object { [string]$_.Identity }) }
foreach ($id in $ids) {
  try {
    $s = Get-MigrationUserStatistics -Identity $id -ErrorAction Stop
    $pct = $s.PercentageComplete
    try { $mv = Get-MoveRequestStatistics -Identity $id -ErrorAction Stop; if ($null -ne $mv.PercentComplete) { $pct = $mv.PercentComplete } } catch { }
    $rows += @{ u = $id; status = [string]$s.Status; state = [string]$s.StatusSummary; pct = $pct; created = [string]$s.CreatedTime; updated = [string]$s.LastUpdatedTime
      bytes = (([string]$s.BytesTransferred) -replace ','); badLimit = [string]$s.BadItemLimit; skipped = $s.SkippedItemCount; largeLimit = [string]$s.LargeItemLimit
      lastSync = [string]$s.LastSuccessfulSyncTime; suspended = [string]$s.SuspendedTime; errorSummary = [string]$s.ErrorSummary; errorTime = [string]$s.ErrorTime
      error = [string]$s.Error; errorCode = [string]$s.ErrorCode; errorType = [string]$s.ErrorType; queued = [string]$s.TotalQueuedDuration
      inProgress = [string]$s.TotalInProgressDuration; synced = [string]$s.TotalSyncedDuration; syncedItems = $s.SyncedItemCount }
  } catch { $rows += @{ u = $id; status = 'Failed'; errorType = 'StatisticsError'; error = $_.Exception.Message } }
}
OC-Log "Migration users read: $($rows.Count)"
OC-Result @{ rows = $rows }
`;
/* source mailbox statistics for the in-progress report (per chunk) */
const sourceStats = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
foreach ($u in @($P.users)) {
  try { $s = Get-EXOMailboxStatistics -Identity $u -ErrorAction Stop
        $rows += @{ u = $u; size = [string]$s.TotalItemSize; deletedSize = [string]$s.TotalDeletedItemSize; items = $s.ItemCount; deletedItems = $s.DeletedItemCount } }
  catch { $rows += @{ u = $u; size = 'Not Found'; deletedSize = 'Not Found'; items = 'Not Found'; deletedItems = 'Not Found' } }
}
OC-Result @{ rows = $rows }
`;
const batchStatus = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$b = Get-MigrationBatch -Identity $P.name -ErrorAction Stop
OC-Result @{ name = [string]$b.Identity; status = [string]$b.Status; total = $b.TotalCount; synced = $b.SyncedCount; finalized = $b.FinalizedCount; failed = $b.FailedCount }
`;

/* ---------- exception: approve skipped items, then complete after 1 minute (per chunk) ---------- */
const approveSkipped = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
foreach ($u in @($P.users)) {
  try {
    $before = [string](Get-MigrationUser -Identity $u -ErrorAction Stop).Status
    Set-MigrationUser -Identity $u -ApproveSkippedItems -Confirm:$false -ErrorAction Stop
    if ($P.completeAfter) { Set-MigrationUser -Identity $u -CompleteAfter 1 -Confirm:$false -ErrorAction Stop }
    $after = [string](Get-MigrationUser -Identity $u -ErrorAction SilentlyContinue).Status
    $rows += @{ u = $u; before = $before; after = $after; action = 'ApprovedSkippedItems' + $(if ($P.completeAfter) { ' + CompleteAfter(1)' } else { '' }) }; OC-Log "Approved: $u"
  } catch { $rows += @{ u = $u; action = 'Error'; error = $_.Exception.Message }; OC-Log "WARNING: $u : $($_.Exception.Message)" }
}
OC-Result @{ rows = $rows }
`;

const removeMigrationUsers = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
foreach ($u in @($P.users)) {
  try { Get-MigrationUser -Identity $u -ErrorAction Stop | Remove-MigrationUser -Confirm:$false -ErrorAction Stop; $rows += @{ u = $u; removed = $true }; OC-Log "Removed $u" }
  catch { $rows += @{ u = $u; removed = $false; error = $_.Exception.Message }; OC-Log "WARNING: $u : $($_.Exception.Message)" }
}
OC-Result @{ rows = $rows }
`;
const completeBatch = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
Complete-MigrationBatch -Identity $P.name -Confirm:$false -ErrorAction Stop
OC-Log "Complete-MigrationBatch sent for $($P.name)"
OC-Result @{ ok = $true }
`;

/* ---------- re-apply delegations in the target (per chunk of rows) ---------- */
const reapplyDelegations = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
foreach ($d in @($P.rows)) {
  $ok = $false; $msg = ''
  try {
    switch ($d.right) {
      'FullAccess' { try { Add-MailboxPermission -Identity $d.owner -User $d.delegate -AccessRights FullAccess -InheritanceType All -AutoMapping $true -Confirm:$false -ErrorAction Stop | Out-Null } catch { if ($_.Exception.Message -notmatch 'already') { throw } }
                     $ok = [bool](Get-MailboxPermission -Identity $d.owner -User $d.delegate -ErrorAction SilentlyContinue | Where-Object { $_.AccessRights -contains 'FullAccess' }) }
      'SendAs'     { try { Add-RecipientPermission -Identity $d.owner -Trustee $d.delegate -AccessRights SendAs -Confirm:$false -ErrorAction Stop | Out-Null } catch { if ($_.Exception.Message -notmatch 'already') { throw } }
                     $ok = [bool](Get-RecipientPermission -Identity $d.owner -Trustee $d.delegate -ErrorAction SilentlyContinue) }
      'SendOnBehalf' { Set-Mailbox -Identity $d.owner -GrantSendOnBehalfTo @{ Add = $d.delegate } -Confirm:$false -ErrorAction Stop
                     $ids = @((Get-Mailbox -Identity $d.owner).GrantSendOnBehalfTo | ForEach-Object { [string]$_ }); $r = Get-Recipient -Identity $d.delegate -ErrorAction SilentlyContinue
                     $ok = ($ids -contains [string]$r.Name) -or ($ids -contains [string]$r.Identity) -or ($ids -contains [string]$r.DistinguishedName) }
    }
  } catch { $msg = $_.Exception.Message }
  $rows += @{ owner = $d.owner; delegate = $d.delegate; right = $d.right; ok = $ok; message = $msg }
  OC-Log ("{0} {1} -> {2}: {3}" -f $d.right, $d.owner, $d.delegate, $(if ($ok) { 'OK' } else { 'NOT CONFIRMED ' + $msg }))
}
OC-Result @{ rows = $rows }
`;

/* ---------- post-forwarding check (source, per chunk) ---------- */
const forwardingCheck = `
if (-not (Get-Command Get-Mailbox -ErrorAction SilentlyContinue) -or -not @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' }).Count) { throw 'Exchange Online is not connected in this session. Run the first task of this phase, Activate PIM roles and connect, then run this step again.' }
$rows = @()
foreach ($x in @($P.rows)) {
  try { $r = Get-Recipient -Identity $x.s -ErrorAction Stop; $ext = ([string]$r.ExternalEmailAddress) -replace '^(?i)smtp:', ''
        $rows += @{ u = $x.s; type = [string]$r.RecipientTypeDetails; actual = $ext; ok = (@($x.expected) -contains $ext.ToLower()) } }
  catch { $rows += @{ u = $x.s; ok = $false; error = $_.Exception.Message } }
}
OC-Result @{ rows = $rows }
`;

/* ---------- OneDrive provisioning check: READ-ONLY (never Request-SPOPersonalSite) ---------- */
const odbCheck = `
$rows = @()
foreach ($x in @($P.rows)) {
  $site = Get-SPOSite -Identity $x.url -ErrorAction SilentlyContinue
  $rows += @{ u = $x.u; url = $x.url; exists = [bool]$site; lock = $(if ($site) { [string]$site.LockState } else { $null }); storageMB = $(if ($site) { $site.StorageUsageCurrent } else { $null }) }
}
OC-Log "OneDrive sites checked: $($rows.Count)"
OC-Result @{ rows = $rows }
`;
const odbUploadMap = `
$path = Join-Path ([IO.Path]::GetTempPath()) ("oc-identitymap-" + [guid]::NewGuid().ToString() + ".csv")
try { [IO.File]::WriteAllText($path, [string]$P.csv, [System.Text.UTF8Encoding]::new($false)); Add-SPOTenantIdentityMap -IdentityMapPath $path; OC-Log "Identity map uploaded" }
finally { Remove-Item $path -Force -ErrorAction SilentlyContinue }
OC-Result @{ ok = $true }
`;
const odbStartMoves = `
$rows = @()
foreach ($x in @($P.rows)) {
  try { Start-SPOCrossTenantUserContentMove -SourceUserPrincipalName $x.s -TargetUserPrincipalName $x.t -TargetCrossTenantHostUrl $P.targetHost -ErrorAction Stop | Out-Null; $rows += @{ u = $x.s; started = $true }; OC-Log "Move started: $($x.s)" }
  catch { $rows += @{ u = $x.s; started = $false; error = $_.Exception.Message }; OC-Log "WARNING: $($x.s) : $($_.Exception.Message)" }
}
OC-Result @{ rows = $rows }
`;
const odbMoveState = `
$rows = @()
foreach ($u in @($P.users)) {
  try { $s = Get-SPOCrossTenantUserContentMoveState -PartnerCrossTenantHostURL $P.targetHost -SourceUserPrincipalName $u -ErrorAction Stop | Select-Object -Last 1
        $rows += @{ u = $u; state = [string]$s.MoveState; target = [string]$s.TargetSiteUrl; source = [string]$s.SourceSiteUrl; started = [string]$s.StartTime; ended = [string]$s.EndTime } }
  catch { $rows += @{ u = $u; state = 'Unknown'; error = $_.Exception.Message } }
}
OC-Result @{ rows = $rows }
`;

const env = `
$mods = @{}
foreach ($n in 'ExchangeOnlineManagement','Microsoft.Graph.Authentication','Microsoft.Online.SharePoint.PowerShell','odmapi') { $m = Get-Module -ListAvailable -Name $n | Sort-Object Version -Descending | Select-Object -First 1; $mods[$n] = $(if ($m) { $m.Version.ToString() } else { $null }) }
OC-Result @{ ps = $PSVersionTable.PSVersion.ToString(); modules = $mods; graphVersions = @(Get-Module -ListAvailable -Name 'Microsoft.Graph.*' | ForEach-Object { $_.Version.ToString() } | Sort-Object -Unique) }
`;

/* ---------- run a team script file headless (Quest ODM, delegations, ENP...) with parameters; it must not prompt ---------- */
const teamScript = `
if (-not (Test-Path -LiteralPath $P.path)) { throw "Team script not found: $($P.path)" }
$args2 = @{}; if ($P.params) { $P.params.PSObject.Properties | ForEach-Object { $args2[$_.Name] = $_.Value } }
OC-Log "Running $($P.path)"
$out = & $P.path @args2 *>&1 | ForEach-Object { $t = ($_ | Out-String).TrimEnd(); if ($t) { OC-Log $t }; $t }
OC-Result @{ ok = $true; lines = @($out).Count }
`;

module.exports = { wrap, signIn, connectWorker, pim, pimStatus, connectExo, connectSpo, compatibility, groupMembers, preflightSource, preflightTarget, createBatch, inProgress, sourceStats, batchStatus, approveSkipped, removeMigrationUsers, completeBatch, reapplyDelegations, forwardingCheck, odbCheck, odbUploadMap, odbStartMoves, odbMoveState, env, teamScript };
