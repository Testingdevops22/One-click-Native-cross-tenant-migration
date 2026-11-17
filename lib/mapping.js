'use strict';
/* Mapping files: built FIRST (T-14 step 1) and rebuilt at the start of T-0 for the users still in the wave.
   Every later step reads from these, and each is downloadable with the name the team scripts expect (config/reports.json):
     map.master       full master list for this sub-batch (both tenants, display names, object IDs, country, window)
     map.userlist     input for pre-flight and in-progress (S-UserPrincipalName, S-Mail, T-UserPrincipalName, T-Mail)
     map.batch        EXO batch import (EmailAddress)
     map.odb          OneDrive provisioning check input (source and target personal site URLs)
     map.identity     OneDrive native-move identity map
     map.questMatch   Quest account matching (source -> target)
     map.questColl    Quest collection (T-UserPrincipalName)
     map.forwarding   post-forwarding check (S-PrimarySMTP -> expected target address)
     map.proofpoint   Proofpoint / IDM list
     map.enp          ENP input (MigrationState filled after cutover)
     map.palo         Palo mapping (columns from config/reports.json > palo.mapping) */
const { personalUrl, lc, local } = require('./util');

function build(ctx, label) {
  const w = ctx.w, s = w.settings, us = w.users.filter(u => !u.excluded), dd = lc(s.target.deliveryDomain);
  const R = (key, title, columns, rows) => ctx.report(key, { title, columns, rows, category: 'mapping' });
  R('map.master', 'Master list (this sub-batch)', ['S-ExternalDirectoryObjectID', 'S-UserPrincipalName', 'S-Mail', 'S-DisplayName', 'T-ExternalDirectoryObjectID', 'T-UserPrincipalName', 'T-Mail', 'T-DisplayName', 'Country', 'Batch', 'Region', 'Migration Window'],
    w.users.map(u => ({ 'S-ExternalDirectoryObjectID': u.sId || '', 'S-UserPrincipalName': u.s, 'S-Mail': u.sSmtp || u.s, 'S-DisplayName': u.name || '', 'T-ExternalDirectoryObjectID': u.tId || '', 'T-UserPrincipalName': u.t, 'T-Mail': u.tSmtp || u.t, 'T-DisplayName': u.tName || u.name || '', Country: u.country || '', Batch: s.batch, Region: s.region, 'Migration Window': u.window || w.window?.label || '' })));
  R('map.userlist', 'Batch user list (pre-flight and in-progress input)', ['S-UserPrincipalName', 'S-Mail', 'T-UserPrincipalName', 'T-Mail'], us.map(u => ({ 'S-UserPrincipalName': u.s, 'S-Mail': u.sSmtp || u.s, 'T-UserPrincipalName': u.t, 'T-Mail': u.tSmtp || u.t })));
  R('map.batch', 'EXO batch import (EmailAddress)', ['EmailAddress'], us.map(u => ({ EmailAddress: u.tSmtp || u.t })));
  R('map.odb', 'OneDrive provisioning check input', ['EmailAddress', 'S-UserPrincipalName', 'T-UserPrincipalName', 'SourcePersonalUrl', 'TargetPersonalUrl'], us.map(u => ({ EmailAddress: u.t, 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t, SourcePersonalUrl: personalUrl(s.source.myHostUrl, u.s), TargetPersonalUrl: personalUrl(s.target.myHostUrl, u.t) })));
  R('map.identity', 'OneDrive identity map (native move)', ['User', 'Source Tenant ID', 'SourceUserPrincipalName', 'TargetUserPrincipalName', 'Source Email Address', 'UserType'], us.map(u => ({ User: 'User', 'Source Tenant ID': s.source.tenantId || '', SourceUserPrincipalName: u.s, TargetUserPrincipalName: u.t, 'Source Email Address': u.sSmtp || u.s, UserType: 'RegularUser' })));
  R('map.questMatch', 'Quest account matching (all users)', ['SourceUPN', 'TargetUPN'], us.map(u => ({ SourceUPN: u.s, TargetUPN: u.t })));
  R('map.questColl', 'Quest collection (all users)', ['T-UserPrincipalName'], us.map(u => ({ 'T-UserPrincipalName': u.t })));
  R('map.forwarding', 'Post-forwarding check input', ['S-PrimarySMTP', 'ExpectedTarget', 'ExpectedTargetDeliveryDomain'], us.map(u => ({ 'S-PrimarySMTP': u.sSmtp || u.s, ExpectedTarget: u.tSmtp || u.t, ExpectedTargetDeliveryDomain: dd ? `${local(u.tSmtp || u.t)}@${dd}` : '' })));
  R('map.proofpoint', 'Proofpoint / IDM list', ['UserPrincipalName'], us.map(u => ({ UserPrincipalName: s.proofpointUse === 't' ? u.t : u.s })));
  R('map.enp', 'ENP input (state filled after cutover)', ['MigrationState', 'S-UserPrincipalName', 'T-UserPrincipalName'], us.map(u => ({ MigrationState: /^Completed/i.test(u.mig?.status || '') ? 'Success' : 'Pending', 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t })));
  const cfg = ctx.reportCfg('palo.mapping'), cols = cfg.columns || ['SourceUPN', 'TargetUPN', 'SourceSMTP', 'TargetSMTP', 'Region', 'MigrationState'];
  const val = (u, c) => ({ SourceUPN: u.s, TargetUPN: u.t, SourceSMTP: u.sSmtp || u.s, TargetSMTP: u.tSmtp || u.t, Region: u.region || s.region, MigrationState: /^Completed/i.test(u.mig?.status || '') ? 'Success' : 'Pending', Country: u.country || '', DisplayName: u.name || '' }[c] ?? '');
  R('map.palo', 'Palo mapping file', cols, us.map(u => Object.fromEntries(cols.map(c => [c, val(u, c)]))));
  return { files: 11, users: us.length, label };
}

module.exports = { build };
