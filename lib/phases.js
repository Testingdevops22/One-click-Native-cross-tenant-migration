'use strict';
/* The phase plan. Each wave has a T-0 (cutover) date; every phase falls on T0 + offset (hub Settings > Phases).
   A phase is a list of tasks. Tasks with the same `group` run at the same time; inside a task, `par` splits users across workers.
   Gates:  before  -> waits for an approval, then runs     (removals, cutover, exceptions)
           after   -> runs, then waits for a review        (final T-0 review, OneDrive routes)
           handoff -> prepares files, runs/opens a team script, waits for "done"
   Every task leaves: a summary, counts, report(s) (data inside the app, download on demand), log lines and runbook evidence.
   To change the plan, edit this file: add a task object to a phase. */
const { lc, local, toCsv, personalUrl, ymdLocal } = require('./util');
const MAPPING = require('./mapping');

const included = w => w.users.filter(u => !u.excluded);
const setU = (u, task, state, note) => { u.st = u.st || {}; u.st[task] = { state, note: note || '' }; };
const yes = b => (b ? 'Yes' : 'No');

/* -------------------- report columns (same headers as the team scripts) -------------------- */
const COLS = {
  combined: ['DisplayName', 'S-UserPrincipalName', 'T-UserPrincipalName', 'Status', 'SourceRecipientType', 'TargetRecipientType', 'TargetPrimarySmtp', 'SourceLicenses', 'TargetLicenses', 'ExchangeEnabled', 'SourceExchangeGuid', 'TargetExchangeGuid', 'PrimarySmtp', 'SourceLitigationHold', 'SourceInPlaceHolds', 'TargetExternalEmail', 'TargetAddress', 'SourceExchangeDN', 'TargetX500DNAddress', 'SourceEmailAddresses', 'GrantSendOnBehalfTo', 'MigrationScopeGroup', 'GroupCheckPerformed', 'MatchedAttributes', 'SourceReasons', 'TargetReasons', 'AppFindings'],
  stats: ['DisplayName', 'UserPrincipalName', 'TotalItemSize', 'TotalDeletedItemSize', 'MailboxGuid', 'DeletedItemCount', 'ItemCount', 'Success'],
  perm: ['MailboxPrimarySmtpAddress', 'MailboxGuid', 'MailboxDisplayName', 'DelegateDisplayName', 'DelegatePrimarySmtpAddress', 'DelegateMailboxExchangeGuid', 'AccessType'],
  inprog: ['S-UserPrincipalName', 'S-PrimarySMTP', 'T-UserPrincipalName', 'T-PrimarySMTP', 'MigrationStartTime', 'LastUpdatedTime', 'Status', 'MigrationState', 'PercentComplete', 'DataTransferred', 'BadItemLimit', 'SkippedItems', 'LargeItemLimit', 'LastSyncTime', 'SuspendedTime', 'ErrorSummary', 'ErrorTime', 'Error', 'ErrorCode', 'ErrorType', 'TotalQueuedDuration', 'TotalInProgressDuration', 'TotalSyncedDuration', 'SyncedItemCount', 'SourceMailboxSize', 'Sourcedeleteditemsize', 'SourceItemcount', 'SourceDeleteditemcount'],
  odbProv: ['EmailAddress', 'S-UserPrincipalName', 'T-UserPrincipalName', 'SourceOneDrive', 'TargetOneDrive', 'TargetSiteUrl', 'Provisioned', 'Route'],
  odbMon: ['User', 'SourceTenantID', 'S-UserPrincipalName', 'T-UserPrincipalName', 'S-EmailAddress', 'UserType', 'DestinationDataLocation', 'MigrationState', 'MoveJobId', 'ErrorMessage', 'FinishedDate', 'TimeStamp', 'TriggeredBy'],
};

/* -------------------- shared task bodies -------------------- */
async function connectTask(ctx, { pim }) {
  /* PIM first if asked for, but never as a gate: whatever PIM answers, Exchange (and SharePoint where possible) is connected next.
     A role that is missing makes the connect itself fail with a clear message, which is the real test. */
  const s = ctx.w.settings, open = [], notes = [];
  let activated = 0;
  for (const side of ['source', 'target']) {
    if (!ctx.signedIn(side)) { if (pim && (s.pim?.[side] || []).filter(Boolean).length) notes.push(`PIM skipped in ${side}: not signed in to Microsoft (Sessions bar)`); continue; }
    const roles = (s.pim?.[side] || []).filter(Boolean);
    try {
      if (pim && roles.length) {
        const r = await ctx.ps(side, 'pim', { roles, hours: s.pim?.hours || 8, justification: s.pim?.justification || `Cross-tenant migration ${ctx.names.batch}`, ticket: s.pim?.ticket || '' });
        const rows = r.result?.roles || []; ctx.pimRecord(side, rows);
        activated += rows.filter(x => x.state === 'activated').length;
        open.push(...rows.filter(x => /needs|pending|failed|not-eligible/.test(x.state)).map(x => `${side}: ${x.role} (${x.state})`));
      } else if (!ctx.demo) { const r = await ctx.ps(side, 'pimStatus', {}); ctx.pimRecord(side, r.result?.roles || []); }
    } catch (e) { notes.push(`PIM ${pim ? 'activation' : 'status'} in ${side} did not run: ${String(e.message).split('\n')[0]}`); }
  }
  if (open.length) ctx.log(`PIM needs you for ${open.length} role(s): ${open.join(', ')}. Carrying on and connecting anyway.`);
  for (const n of notes) ctx.log(`${n}. Carrying on and connecting anyway.`);
  if (!ctx.demo && activated) { ctx.log('Waiting 15 s for the newly activated roles to apply…'); await new Promise(r => setTimeout(r, 15000)); }
  await ctx.ensure('source');
  await ctx.ensure('target');
  // SharePoint Online is only needed for the OneDrive steps, and its module is Windows-only: never let it block Exchange work
  const spoMiss = [];
  for (const side of ['source', 'target']) {
    try { await ctx.ensure(side + '-spo'); }
    catch (e) { spoMiss.push(`${side} (${String(e.message || e).split('\n')[0]})`); }
  }
  if (spoMiss.length) ctx.log(`SharePoint not connected: ${spoMiss.join('; ')}. Exchange steps can go ahead; OneDrive steps will ask again when they run (use a Windows VM for them).`);
  const warn = open.length + notes.length + spoMiss.length;
  const parts = ['Exchange connected in both tenants', spoMiss.length ? `SharePoint not connected (${spoMiss.length})` : 'SharePoint connected', open.length ? `${open.length} PIM role(s) need you` : null, activated ? `${activated} role(s) activated` : null].filter(Boolean);
  return { summary: parts.join('; '), counts: { ok: 2 + (spoMiss.length ? 0 : 2) + activated, warn } };
}

async function inProgressTask(ctx, phaseLabel) {
  const w = ctx.w, us = included(w);
  if (!w.data.batch?.name) throw new Error('No migration batch yet. Run the T-14 preload first.');
  const ids = us.map(u => u.tSmtp || u.t);
  const [src, mig] = await Promise.all([
    ctx.par('source', 'sourceStats', { users: us.map(u => u.sSmtp || u.s) }, 'users', 'source mailbox statistics'),
    ctx.par('target', 'inProgress', { users: ids, batch: w.data.batch.name }, 'users', 'migration statistics'),
  ]);
  const sm = new Map((src.rows || []).map(r => [lc(r.u), r])), mm = new Map((mig.rows || []).map(r => [lc(r.u), r]));
  ctx.applyMig(mig.rows || []);
  const rows = us.map(u => { const m = mm.get(lc(u.tSmtp || u.t)) || {}, s = sm.get(lc(u.sSmtp || u.s)) || {}; return {
    'S-UserPrincipalName': u.s, 'S-PrimarySMTP': u.sSmtp || u.s, 'T-UserPrincipalName': u.t, 'T-PrimarySMTP': u.tSmtp || u.t,
    MigrationStartTime: m.created, LastUpdatedTime: m.updated, Status: m.status || 'NotFound', MigrationState: m.state || m.status, PercentComplete: m.pct, DataTransferred: m.bytes,
    BadItemLimit: m.badLimit, SkippedItems: m.skipped, LargeItemLimit: m.largeLimit, LastSyncTime: m.lastSync, SuspendedTime: m.suspended, ErrorSummary: m.errorSummary, ErrorTime: m.errorTime,
    Error: m.error, ErrorCode: m.errorCode, ErrorType: m.errorType, TotalQueuedDuration: m.queued, TotalInProgressDuration: m.inProgress, TotalSyncedDuration: m.synced, SyncedItemCount: m.syncedItems,
    SourceMailboxSize: s.size, Sourcedeleteditemsize: s.deletedSize, SourceItemcount: s.items, SourceDeleteditemcount: s.deletedItems }; });
  const by = {}; rows.forEach(r => { by[r.Status] = (by[r.Status] || 0) + 1; });
  us.forEach(u => setU(u, ctx.task.id, /Fail/i.test(u.mig?.status) ? 'fail' : (/Synced|Completed/i.test(u.mig?.status) ? 'ok' : 'warn'), u.mig?.status));
  ctx.report('inprogress', { title: `${phaseLabel} in-progress report`, columns: COLS.inprog, rows, splitBy: 'Status', chart: { type: 'bar', label: 'Users by migration status', data: by } });
  const failed = rows.filter(r => /Fail/i.test(r.Status)).length, approval = rows.filter(r => /NeedsApproval/i.test(r.Status + r.MigrationState)).length;
  return { summary: Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ') + (approval ? ` (${approval} need approval of skipped items)` : ''), counts: { ok: (by.Synced || 0) + (by.Completed || 0), fail: failed, warn: approval } };
}


async function preflightTask(ctx, { final } = {}) {
          const w = ctx.w, s = w.settings, us = included(w);
          const grp = s.source.eligibleGroup ? ctx.ps('source', 'groupMembers', { group: s.source.eligibleGroup }) : Promise.resolve({ result: null });
          const [g, src, tgt] = await Promise.all([grp,
            ctx.par('source', 'preflightSource', { users: us.map(u => u.s), delegations: true }, 'users', 'source mailboxes'),
            ctx.par('target', 'preflightTarget', { users: us.map(u => u.t) }, 'users', 'target MailUsers')]);
          w.data.groupMembers = g.result?.members || null;
          const sm = new Map((src.rows || []).map(r => [lc(r.u), r])), tm = new Map((tgt.rows || []).map(r => [lc(r.u), r]));
          for (const u of us) { u.pf = { src: sm.get(lc(u.s)) || { found: false, error: 'No result' }, tgt: tm.get(lc(u.t)) || { found: false, error: 'No result' } }; if (u.pf.src.primary) u.sSmtp = u.sSmtp || u.pf.src.primary; if (u.pf.tgt.primary) u.tSmtp = u.tSmtp || u.pf.tgt.primary; }
          w.data.delegations = src.delegations || [];
          ctx.rules('preflight'); ctx.rules('delegations');
          if (final) { for (const u of us) { const b = w.findings.filter(f => f.stage === 'preflight' && f.level === 'block' && lc(f.user) === lc(u.s)); u.t0Invalid = b.length ? b.map(f => f.title + (f.msg ? `: ${f.msg}` : '')).join('; ') : ''; } } else ctx.applyBlocks('preflight');
          const bad = u => final ? u.t0Invalid : u.excluded;
          const fset = f => w.findings.filter(x => x.stage === 'preflight' && lc(x.user) === lc(f));
          const gset = w.data.groupMembers ? new Set(w.data.groupMembers.map(lc)) : null;
          const rows = us.map(u => { const a = u.pf.src, b = u.pf.tgt, fs = fset(u.s); const srcR = fs.filter(f => /src|hold|scope|auto|src-licence/.test(f.rule)), tgtR = fs.filter(f => !srcR.includes(f));
            const matched = []; if (a.guid && a.guid === b.guid) matched.push('ExchangeGuid'); if (b.external && (a.addresses || []).some(x => lc(x).replace(/^smtp:/, '') === lc(b.external))) matched.push('ExternalEmailAddress'); if (a.ldn && (b.addresses || []).some(x => lc(x) === lc('x500:' + a.ldn))) matched.push('LegacyExchangeDN/X500'); if (gset && gset.has(lc(u.s))) matched.push('Distribution Group Scope Ok');
            return { DisplayName: a.name || '', 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t, Status: bad(u) ? 'Invalid' : 'Valid', SourceRecipientType: a.type || '', TargetRecipientType: b.type || '', TargetPrimarySmtp: b.primary || 'Not Found',
              SourceLicenses: (a.skus || []).join('; '), TargetLicenses: (b.skus || []).join('; '), ExchangeEnabled: a.exchangePlan == null ? '' : String(!!a.exchangePlan), SourceExchangeGuid: a.guid || '', TargetExchangeGuid: b.guid || '', PrimarySmtp: a.primary || '',
              SourceLitigationHold: a.lit ? 'Yes' : 'No', SourceInPlaceHolds: (a.holds || []).length ? a.holds.join('; ') : 'None', TargetExternalEmail: b.external || '', TargetAddress: b.targetAddress || '', SourceExchangeDN: a.ldn || '', TargetX500DNAddress: (b.addresses || []).filter(x => /^x500:/i.test(x)).join('; '),
              SourceEmailAddresses: (a.addresses || []).join('; '), GrantSendOnBehalfTo: (a.sendOnBehalf || []).join('; '), MigrationScopeGroup: gset ? (gset.has(lc(u.s)) ? 'Yes' : 'No') : 'Check Failed', GroupCheckPerformed: gset ? 'Yes' : 'No',
              MatchedAttributes: matched.join(', ') || 'None', SourceReasons: srcR.map(f => f.title).join('; ') || (a.found ? 'None' : 'Source mailbox not found'), TargetReasons: tgtR.map(f => f.title).join('; ') || (b.found ? 'None' : 'Target mail user not found'), AppFindings: fs.map(f => `${f.level}: ${f.title}`).join('; ') }; });
          const invalid = rows.filter(r => r.Status === 'Invalid'), valid = rows.filter(r => r.Status === 'Valid');
          const reasons = {}; for (const u of us.filter(bad)) { const k = bad(u).split(':')[0]; reasons[k] = (reasons[k] || 0) + 1; }
          ctx.report('preflight.combined', { title: 'Pre-flight combined results', columns: COLS.combined, rows, chart: { type: 'donut', label: 'Valid vs invalid', data: { Valid: valid.length, Invalid: invalid.length } } });
          ctx.report('preflight.valid', { title: 'Valid users', columns: COLS.combined, rows: valid });
          ctx.report('preflight.invalid', { title: 'Invalid users (with reasons)', columns: COLS.combined, rows: invalid, chart: { type: 'bar', label: 'Invalid users by reason', data: reasons } });
          ctx.report('preflight.validEmail', { title: 'Valid users - EmailAddress (preload input)', columns: ['EmailAddress'], rows: valid.map(r => ({ EmailAddress: r.TargetPrimarySmtp !== 'Not Found' ? r.TargetPrimarySmtp : r['T-UserPrincipalName'] })) });
          ctx.report('preflight.stats', { title: 'Mailbox statistics', columns: COLS.stats, rows: us.map(u => ({ DisplayName: u.pf.src.name || '', UserPrincipalName: u.s, TotalItemSize: u.pf.src.size || '', TotalDeletedItemSize: u.pf.src.deletedSize || '', MailboxGuid: u.pf.src.mailboxGuid || u.pf.src.guid || '', DeletedItemCount: u.pf.src.deletedItems ?? '', ItemCount: u.pf.src.items ?? '', Success: String(!!u.pf.src.found) })) });
          const permRows = right => (w.data.delegations || []).filter(d => d.right === right).map(d => { const o = ctx.lookup(d.owner), g = ctx.lookup(d.delegate); return { MailboxPrimarySmtpAddress: o?.sSmtp || d.owner, MailboxGuid: o?.pf?.src?.guid || '', MailboxDisplayName: o?.pf?.src?.name || '', DelegateDisplayName: g?.pf?.src?.name || 'Unknown', DelegatePrimarySmtpAddress: d.delegate, DelegateMailboxExchangeGuid: g?.pf?.src?.guid || 'Unknown', AccessType: right }; });
          ctx.report('preflight.fullaccess', { title: 'Full Access permissions', columns: COLS.perm, rows: permRows('FullAccess') });
          ctx.report('preflight.sendas', { title: 'Send As permissions', columns: COLS.perm, rows: permRows('SendAs') });
          ctx.report('preflight.sendonbehalf', { title: 'Send on Behalf permissions', columns: COLS.perm, rows: permRows('SendOnBehalf') });
          us.forEach(u => setU(u, ctx.task.id, bad(u) ? 'fail' : (ctx.userWarn(u, 'preflight') ? 'warn' : 'ok'), bad(u) || ''));
          return { summary: `${final ? 'T-0 re-check: ' : ''}${valid.length} valid, ${invalid.length} invalid${final && invalid.length ? ' (go to the removal list)' : ''}; ${(w.data.delegations || []).length} delegation(s) exported`, counts: { ok: valid.length, fail: invalid.length } };
}

async function odbCheckTask(ctx, { final } = {}) {
          const w = ctx.w, s = w.settings, us = final ? ctx.completed() : included(w);
          if (!us.length) return { summary: final ? 'No completed mailboxes yet' : 'No users', skipped: true };
          const [a, b] = await Promise.all([
            ctx.par('source-spo', 'odbCheck', { rows: us.map(u => ({ u: u.s, url: personalUrl(s.source.myHostUrl, u.s) })) }, 'rows', 'source OneDrives'),
            ctx.par('target-spo', 'odbCheck', { rows: us.map(u => ({ u: u.t, url: personalUrl(s.target.myHostUrl, u.t) })) }, 'rows', 'target OneDrives')]);
          const am = new Map((a.rows || []).map(x => [lc(x.u), x])), bm = new Map((b.rows || []).map(x => [lc(x.u), x]));
          for (const u of us) { const sx = am.get(lc(u.s)), tx = bm.get(lc(u.t)); u.odb = { srcExists: !!sx?.exists, tgtExists: !!tx?.exists, tgtUrl: tx?.url, route: !sx?.exists ? 'none' : (tx?.exists ? 'quest' : 'native') }; setU(u, ctx.task.id, 'ok', u.odb.route === 'quest' ? '3rd party (Quest)' : u.odb.route === 'native' ? '1st party (native)' : 'No source OneDrive'); }
          ctx.rules('odbcheck');
          const c = r => us.filter(u => u.odb.route === r).length;
          ctx.report('odb.provisioning', { title: 'OneDrive provisioning results', columns: COLS.odbProv, rows: us.map(u => ({ EmailAddress: u.tSmtp || u.t, 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t, SourceOneDrive: yes(u.odb.srcExists), TargetOneDrive: yes(u.odb.tgtExists), TargetSiteUrl: u.odb.tgtExists ? u.odb.tgtUrl : '', Provisioned: yes(u.odb.tgtExists), Route: u.odb.route === 'quest' ? '3rd party (Quest ODM)' : u.odb.route === 'native' ? '1st party (native move)' : 'No OneDrive' })),
            chart: { type: 'donut', label: 'OneDrive route', data: { '1st party (native)': c('native'), '3rd party (Quest)': c('quest'), 'No source OneDrive': c('none') } } });
          const q = us.filter(u => u.odb.route === 'quest');
          ctx.report('quest.matching', { title: 'Quest account matching (provisioned users)', columns: ['SourceUPN', 'TargetUPN'], rows: q.map(u => ({ SourceUPN: u.s, TargetUPN: u.t })) });
          ctx.report('quest.collection', { title: 'Quest collection file (provisioned users)', columns: ['T-UserPrincipalName'], rows: q.map(u => ({ 'T-UserPrincipalName': u.t })) });
          return { summary: `${final ? 'Routes decided: ' : 'Early look: '}${c('native')} not provisioned -> 1st party, ${c('quest')} provisioned -> Quest, ${c('none')} with no OneDrive`, counts: { ok: c('native'), warn: c('quest') } };
}

/* -------------------- the plan -------------------- */
const PHASES = [
  {
    id: 't14', label: 'T-14', title: 'Mapping files, pre-flight and preload', desc: 'Build every mapping file first, then validate every user, export delegations, check OneDrive provisioning (read-only), tell the hierarchy who is invalid and why, then preload the valid users.',
    tasks: [
      { id: 't14.mapping', title: 'Build all mapping files', desc: 'First step of the wave. Checks the user map (blanks, duplicates, batch size, apostrophes) and writes every mapping file the later steps read: batch user list (pre-flight and in-progress), EXO batch import, OneDrive check input, identity map, Quest matching and collection, forwarding check, Proofpoint list, ENP and Palo. See the Mapping files tab.', scripts: [],
        async run(ctx) {
          const w = ctx.w; if (!w.users.length) throw new Error('No users in this wave. Import the batch list on the Waves page or the Users tab first.');
          ctx.rules('import'); ctx.applyBlocks('import');
          w.users.forEach(u => setU(u, 't14.mapping', u.excluded ? 'fail' : 'ok', u.excluded || ''));
          const m = MAPPING.build(ctx, 'T-14'); const ok = included(w).length;
          return { summary: `${m.files} mapping files written for ${ok} of ${w.users.length} users`, counts: { ok, fail: w.users.length - ok } };
        } },
      { id: 't14.connect', optional: true, title: 'Activate PIM roles and connect', desc: 'Activates the listed PIM roles in both tenants (Graph selfActivate), then connects Exchange Online and SharePoint Online. PIM never blocks: if a role needs the portal or an approver it is reported and the connect goes ahead. Every later step also connects on its own if needed.', scripts: ['pim', 'connectExo', 'connectSpo'], run: ctx => connectTask(ctx, { pim: true }) },
      { id: 't14.compat', group: 'checks', title: 'SharePoint cross-tenant compatibility', desc: 'Get-SPOCrossTenantCompatibilityStatus and the trust check, from both sides.', scripts: ['compatibility'],
        async run(ctx) {
          const s = ctx.w.settings;
          const [a, b] = await Promise.all([ctx.ps('source-spo', 'compatibility', { partnerHost: s.target.myHostUrl, partnerRole: 'Target' }), ctx.ps('target-spo', 'compatibility', { partnerHost: s.source.myHostUrl, partnerRole: 'Source' })]);
          ctx.w.data.compat = { source: a.result, target: b.result };
          const good = x => /compatible/i.test(x?.compatibility || '') && !/incompatible/i.test(x?.compatibility || ''), trustOk = x => /GoodToProceed/i.test(x?.trust || '');
          if (!good(a.result) || !good(b.result)) throw new Error(`Tenants not compatible: source "${a.result?.compatibility}", target "${b.result?.compatibility}"`);
          const warn = !trustOk(a.result) || !trustOk(b.result);
          return { summary: `Compatible both ways; trust ${warn ? 'NOT confirmed' : 'GoodToProceed'}`, counts: warn ? { warn: 1 } : { ok: 1 } };
        } },
      { id: 't14.preflight', group: 'checks', parallel: true, title: 'Mailbox pre-flight (+ delegation export)', desc: 'Source: mailbox, holds, Exchange licence, eligibility group, statistics, Full Access / Send As / Send on Behalf. Target: MailUser, Exchange + T2T licence, ExchangeGuid, ArchiveGuid, ExternalEmailAddress, x500. Reads the batch user list mapping file. Source and target run at the same time; users are split across workers. Invalid users are excluded from the preload.', scripts: ['groupMembers', 'preflightSource', 'preflightTarget'], run: ctx => preflightTask(ctx) },
      { id: 't14.odbcheck', group: 'checks', parallel: true, optional: true, title: 'OneDrive provisioning: early look (read-only)', desc: 'Early read-only look at who already has a target OneDrive, so Quest can be prepared at T-10. The deciding check runs again at T-0 after cutover. Never requests provisioning.', scripts: ['odbCheck'], run: ctx => odbCheckTask(ctx) },
      { id: 't14.notify', title: 'Send the pre-flight report to the hierarchy', desc: 'Posts the summary to Teams and emails ValidUsers / InvalidUsers / OneDrive routes to the lead and manager.', scripts: [],
        async run(ctx) {
          const w = ctx.w, inv = w.users.filter(u => u.excluded);
          const facts = [['Users', w.users.length], ['Valid', included(w).length], ['Invalid', inv.length], ['OneDrive 1st party', included(w).filter(u => u.odb?.route === 'native').length], ['OneDrive Quest', included(w).filter(u => u.odb?.route === 'quest').length]];
          const r = await ctx.notify('reportReady', { title: `T-14 pre-flight: ${w.name}`, text: inv.length ? `${inv.length} user(s) are invalid and will not be preloaded. Top reasons: ${[...new Set(inv.map(u => u.excluded.split(':')[0]))].slice(0, 4).join('; ')}.` : 'All users passed pre-flight.', facts, attach: ['preflight.valid', 'preflight.invalid', 'odb.provisioning'], to: 'hierarchy' });
          return { summary: r.summary, counts: { ok: 1 } };
        } },
      { id: 't14.preload', title: 'Preload: create the migration batch (AutoStart)', desc: 'Creates the batch from ValidUsers_EmailAddress with AutoStart and no auto-complete, so it syncs and waits for T-0.', scripts: ['createBatch'],
        async run(ctx) {
          const w = ctx.w, s = w.settings, us = included(w);
          if (!us.length) throw new Error('No valid users to preload.');
          const name = w.data.batch?.name || ctx.names.batch;
          const addr = us.map(u => u.tSmtp || u.t);
          ctx.report('preload.batch', { title: 'Batch import file', columns: ['EmailAddress'], rows: addr.map(a => ({ EmailAddress: a })) });
          if (!w.data.batch?.name) {
            const r = await ctx.ps('target', 'createBatch', { name, endpoint: s.target.migrationEndpoint, testMailbox: addr[0], deliveryDomain: s.target.deliveryDomain, users: addr, notify: s.notifyBatch || '' });
            w.data.batch = { name: r.result?.name || name, created: new Date().toISOString(), users: addr.length };
          }
          us.forEach(u => setU(u, 't14.preload', 'ok', 'In batch'));
          return { summary: `Batch ${w.data.batch.name} created with ${addr.length} users (AutoStart, syncing)`, counts: { ok: addr.length } };
        } },
    ]
  },
  {
    id: 't10', label: 'T-10', title: 'In-progress report', desc: 'Sync statistics for every user in the batch, split by status, sent to the hierarchy. Quest preload for provisioned OneDrives.',
    tasks: [
      { id: 't10.connect', title: 'Activate PIM roles and connect', desc: 'Refreshes the PIM role status and makes sure Exchange (and SharePoint) are connected. Optional: every step connects on its own if needed.', optional: true, scripts: ['pim', 'connectExo', 'connectSpo'], run: ctx => connectTask(ctx, { pim: false }) },
      { id: 't10.inprogress', group: 'work', parallel: true, title: 'EXO in-progress report', desc: 'Get-MigrationUserStatistics + Get-MoveRequestStatistics per user (target) and mailbox statistics (source), at the same time, split across workers. Same columns as the team script v3.0, with the per-status split fixed.', scripts: ['inProgress', 'sourceStats'], run: ctx => inProgressTask(ctx, 'T-10') },
      { id: 't10.quest', group: 'work', title: 'Quest ODM preload (provisioned OneDrives)', optional: true, gate: 'handoff', desc: 'Runs the team Quest preload script headless (path in wave Settings > Team scripts). Until that script is plugged in, it prepares the matching and collection files and waits for you to confirm Quest is done.', scripts: ['teamScript'],
        async run(ctx) {
          const q = included(ctx.w).filter(u => u.odb?.route === 'quest');
          if (!q.length) return { summary: 'No provisioned OneDrives: nothing for Quest', skipped: true };
          const r = await ctx.teamScript('questPreload', { Collection: ctx.names.collection, Users: q.map(u => u.t) });
          return { summary: r.ok ? `Quest preload script ran for ${q.length} user(s)` : `${q.length} user(s) ready for Quest. ${r.message}`, counts: { warn: q.length } };
        } },
      { id: 't10.notify', title: 'Send the in-progress report', scripts: [], desc: 'Teams card + email with the report attached.',
        async run(ctx) { const r = await ctx.notify('reportReady', { title: `T-10 in-progress: ${ctx.w.name}`, text: ctx.w.tasks['t10.inprogress']?.summary || '', attach: ['inprogress'], to: 'hierarchy', phase: 't10' }); return { summary: r.summary }; } },
    ]
  },
  {
    id: 't4', label: 'T-4', title: 'In-progress report and fixes', desc: 'Second in-progress report. Users stuck on NeedsApproval can be approved (with sign-off). Pre-flight can be re-run to catch changes.',
    tasks: [
      { id: 't4.connect', title: 'Activate PIM roles and connect', desc: 'Refreshes the PIM role status and makes sure Exchange (and SharePoint) are connected. Optional: every step connects on its own if needed.', optional: true, scripts: ['pim', 'connectExo', 'connectSpo'], run: ctx => connectTask(ctx, { pim: false }) },
      { id: 't4.inprogress', parallel: true, title: 'EXO in-progress report', desc: 'Same as T-10.', scripts: ['inProgress', 'sourceStats'], run: ctx => inProgressTask(ctx, 'T-4') },
      { id: 't4.approve', optional: true, gate: 'before', parallel: true, title: 'Exception: approve skipped items', approveText: 'Approve skipped items for these users', desc: 'Only for users stuck on NeedsApproval. Accepts the loss of the skipped items, then sets CompleteAfter 1. Needs sign-off.', scripts: ['approveSkipped'],
        preview: w => w.users.filter(u => !u.excluded && /NeedsApproval/i.test(`${u.mig?.status} ${u.mig?.detail || ''}`)).map(u => ({ user: u.s, addr: u.tSmtp || u.t, reason: u.mig?.status })),
        async run(ctx) {
          const list = this.preview(ctx.w); if (!list.length) return { summary: 'Nobody waiting for approval', counts: { ok: 0 } };
          const r = await ctx.par('target', 'approveSkipped', { users: list.map(x => x.addr), completeAfter: false }, 'users', 'approvals');
          ctx.report('approve.skipped', { title: 'Approval fix report', columns: ['EmailAddress', 'MigrationUserStatus', 'ActionTaken', 'PostActionStatus', 'Error'], rows: (r.rows || []).map(x => ({ EmailAddress: x.u, MigrationUserStatus: x.before, ActionTaken: x.action, PostActionStatus: x.after, Error: x.error || '' })) });
          return { summary: `${(r.rows || []).filter(x => !x.error).length} approved`, counts: { ok: list.length } };
        } },
      { id: 't4.notify', title: 'Send the in-progress report', scripts: [], desc: 'Teams card + email with the report attached.',
        async run(ctx) { const r = await ctx.notify('reportReady', { title: `T-4 in-progress: ${ctx.w.name}`, text: ctx.w.tasks['t4.inprogress']?.summary || '', attach: ['inprogress'], to: 'hierarchy', phase: 't4' }); return { summary: r.summary }; } },
    ]
  },
  {
    id: 't3', label: 'T-3', title: 'Business removal list', desc: 'Upload the T-3 removal list from the business, approve it, and the users are removed from the batch (and from the Quest collection when that script is plugged in).',
    tasks: [
      { id: 't3.connect', title: 'Activate PIM roles and connect', desc: 'Refreshes the PIM role status and makes sure Exchange (and SharePoint) are connected. Optional: every step connects on its own if needed.', optional: true, scripts: ['pim', 'connectExo'], run: ctx => connectTask(ctx, { pim: false }) },
      { id: 't3.removals', gate: 'before', parallel: true, title: 'Remove the business removal list', approveText: 'Remove these users from the batch', desc: 'Users on the uploaded T-3 list (Users tab > Removal list) are removed with Remove-MigrationUser and written to the REMOVE file with the reason.', scripts: ['removeMigrationUsers'],
        preview: w => (w.data.removeList || []).map(a => { const u = w.users.find(x => [x.s, x.t, x.sSmtp, x.tSmtp].some(y => lc(y) === lc(a))); return u && !u.excluded ? { user: u.s, addr: u.tSmtp || u.t, reason: 'On the T-3 business removal list' } : null; }).filter(Boolean),
        async run(ctx) {
          const list = this.preview(ctx.w); if (!list.length) return { summary: 'No users on the removal list', counts: { ok: 0 } };
          const r = await ctx.par('target', 'removeMigrationUsers', { users: list.map(x => x.addr) }, 'users', 'removals');
          for (const x of list) { const u = ctx.lookup(x.user); u.excluded = x.reason; setU(u, 't3.removals', 'fail', x.reason); }
          ctx.report('removals.t3', { title: 'T-3 removals (REMOVE file)', columns: ['S-UserPrincipalName', 'T-UserPrincipalName', 'Reason', 'Removed'], rows: list.map(x => ({ 'S-UserPrincipalName': x.user, 'T-UserPrincipalName': x.addr, Reason: x.reason, Removed: (r.rows || []).find(y => lc(y.u) === lc(x.addr))?.removed ?? '' })) });
          await ctx.teamScript('questRemovals', { Users: list.map(x => x.addr) }).catch(() => { });
          return { summary: `${list.length} user(s) removed`, counts: { fail: list.length } };
        } },
    ]
  },
  {
    id: 't0', label: 'T-0', title: 'Cutover day', desc: 'Mapping files for today, then in-progress and pre-flight side by side, review, removals and cutover (both need approval). After cutover: delegations, forwarding, OneDrive provisioning check, Proofpoint and Palo side by side; then OneDrive native move (not provisioned) and Quest (provisioned).',
    tasks: [
      { id: 't0.connect', optional: true, title: 'Activate PIM roles and connect', desc: 'Activates the roles for the day and connects all four sessions. PIM never blocks: steps connect on their own.', scripts: ['pim', 'connectExo', 'connectSpo'], run: ctx => connectTask(ctx, { pim: true }) },
      { id: 't0.mapping', title: 'Rebuild mapping files for today', desc: 'Rebuilds every mapping file for the users still in the wave, so the in-progress, pre-flight, OneDrive, forwarding, Proofpoint and Palo steps read today\'s list.', scripts: [],
        async run(ctx) { const m = MAPPING.build(ctx, 'T-0'); return { summary: `${m.files} mapping files rebuilt for ${m.users} users`, counts: { ok: m.users } }; } },
      { id: 't0.final', group: 'precheck', parallel: true, title: 'Final in-progress report', desc: 'Last in-progress report: who is Synced, who Failed, who needs approval.', scripts: ['inProgress', 'sourceStats'], run: ctx => inProgressTask(ctx, 'T-0') },
      { id: 't0.preflight', group: 'precheck', parallel: true, title: 'Pre-flight re-check (+ fresh delegation export)', desc: 'Runs pre-flight again on today\'s users at the same time as the in-progress report: valid and invalid users with reasons, and a fresh Full Access / Send As / Send on Behalf export used to re-apply delegations after cutover. Invalid users go to the removal list; nobody is excluded silently.', scripts: ['groupMembers', 'preflightSource', 'preflightTarget'], run: ctx => preflightTask(ctx, { final: true }) },
      { id: 't0.review', gate: 'after', title: 'Review in-progress and pre-flight', approveText: 'Reviewed: go to removals', desc: 'Both reports side by side: failed in sync, invalid in pre-flight, delegations exported. Review, then continue to removals.', scripts: [],
        async run(ctx) { const w = ctx.w, inc = included(w); const failed = inc.filter(u => /Fail/i.test(u.mig?.status || '')).length, inval = inc.filter(u => u.t0Invalid).length, appr = inc.filter(u => /NeedsApproval/i.test(u.mig?.status || '')).length;
          return { summary: `${failed} failed in sync, ${inval} invalid in pre-flight, ${appr} need approval of skipped items, ${(w.data.delegations || []).length} delegation(s) ready to re-apply`, counts: { ok: inc.length - failed - inval, fail: failed + inval, warn: appr } }; } },
      { id: 't0.removals', gate: 'before', parallel: true, title: 'Remove failed and invalid users', approveText: 'Remove these users from the batch', desc: 'Users that failed in the in-progress report or are invalid in the T-0 pre-flight are removed from the batch and listed for remediation (REMOVE file), after a lead or manager approves.', scripts: ['removeMigrationUsers'],
        preview: w => w.users.filter(u => !u.excluded && (/Fail/i.test(u.mig?.status || '') || u.t0Invalid)).map(u => ({ user: u.s, addr: u.tSmtp || u.t, reason: [/Fail/i.test(u.mig?.status || '') ? 'Failed in sync: ' + (u.mig?.error || u.mig?.status) : '', u.t0Invalid ? 'Invalid in T-0 pre-flight: ' + u.t0Invalid : ''].filter(Boolean).join(' | ') })),
        async run(ctx) {
          const list = this.preview(ctx.w); if (!list.length) return { summary: 'Nothing to remove', counts: { ok: 0 } };
          const r = await ctx.par('target', 'removeMigrationUsers', { users: list.map(x => x.addr) }, 'users', 'removals');
          for (const x of list) { const u = ctx.lookup(x.user); u.excluded = x.reason; setU(u, 't0.removals', 'fail', x.reason); }
          ctx.report('removals.t0', { title: 'Remediation list (REMOVE file)', columns: ['S-UserPrincipalName', 'T-UserPrincipalName', 'Reason', 'Removed'], rows: list.map(x => ({ 'S-UserPrincipalName': x.user, 'T-UserPrincipalName': x.addr, Reason: x.reason, Removed: (r.rows || []).find(y => lc(y.u) === lc(x.addr))?.removed ?? '' })) });
          return { summary: `${list.length} user(s) removed and listed for remediation`, counts: { fail: list.length } };
        } },
      { id: 't0.cutover', gate: 'before', monitor: true, title: 'Mailbox cutover', approveText: 'Approve the cutover', desc: 'Complete-MigrationBatch after your approval, then checks every user until Completed or Failed, and writes the cutover report.', scripts: ['completeBatch', 'inProgress'],
        async run(ctx) {
          const w = ctx.w;
          if (!w.data.cutoverSent) { await ctx.ps('target', 'completeBatch', { name: w.data.batch.name }); w.data.cutoverSent = new Date().toISOString(); ctx.save(); ctx.notify('taskDone', { title: `Cutover started: ${w.name}`, text: `Complete-MigrationBatch sent for ${w.data.batch.name}.`, to: 'hierarchy' }); }
          const done = st => /^(Completed|CompletedWithWarning|Failed|Stopped)/i.test(st || '');
          await ctx.poll(async () => { const r = await ctx.par('target', 'inProgress', { users: included(w).map(u => u.tSmtp || u.t), batch: w.data.batch.name }, 'users', 'cutover status'); ctx.applyMig(r.rows || []); return (r.rows || []).length && r.rows.every(x => done(x.status)); });
          const rows = included(w).map(u => ({ 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t, MigrationState: /^Completed/i.test(u.mig?.status) ? 'Success' : (u.mig?.status || 'Unknown'), Detail: u.mig?.error || '' }));
          included(w).forEach(u => setU(u, 't0.cutover', /^Completed/i.test(u.mig?.status) ? 'ok' : 'fail', u.mig?.status));
          const ok = rows.filter(r => r.MigrationState === 'Success').length;
          ctx.report('cutover', { title: 'Cutover report', columns: ['S-UserPrincipalName', 'T-UserPrincipalName', 'MigrationState', 'Detail'], rows, chart: { type: 'donut', label: 'Cutover result', data: { Success: ok, Other: rows.length - ok } } });
          ctx.report('enp', { title: 'ENP input (EXO report)', columns: ['MigrationState', 'S-UserPrincipalName', 'T-UserPrincipalName'], rows: rows.map(r => ({ MigrationState: r.MigrationState, 'S-UserPrincipalName': r['S-UserPrincipalName'], 'T-UserPrincipalName': r['T-UserPrincipalName'] })) });
          return { summary: `${ok} completed, ${rows.length - ok} not completed`, counts: { ok, fail: rows.length - ok } };
        } },
      { id: 't0.delegations', group: 'post', parallel: true, title: 'Re-apply delegations in the target', desc: 'Takes Full Access / Send As / Send on Behalf from the pre-flight export, maps both sides to target addresses, applies and reads back. Uses the team delegation script instead when its path is set.', scripts: ['reapplyDelegations'],
        async run(ctx) {
          const w = ctx.w, done = new Set(ctx.completed().map(u => lc(u.s))), rows = [], skipped = [];
          for (const d of (w.data.delegations || [])) { const o = ctx.lookup(d.owner), g = ctx.lookup(d.delegate); if (!o || !done.has(lc(o.s))) continue; if (!g) { skipped.push({ ...d, reason: 'Delegate not in the map' }); continue; } rows.push({ owner: o.tSmtp || o.t, delegate: g.tSmtp || g.t, right: d.right }); }
          const team = await ctx.teamScript('delegations', { Rows: rows }).catch(e => ({ ok: false, message: e.message }));
          let res = [];
          if (!team.ok && rows.length) res = (await ctx.par('target', 'reapplyDelegations', { rows }, 'rows', 'delegations')).rows || [];
          ctx.report('delegations.reapply', { title: 'Delegations re-applied', columns: ['owner', 'delegate', 'right', 'ok', 'message'], rows: [...res.map(x => ({ ...x, ok: x.ok ? 'Confirmed' : 'Not confirmed' })), ...skipped.map(x => ({ owner: x.owner, delegate: x.delegate, right: x.right, ok: 'Skipped', message: x.reason }))], chart: { type: 'bar', label: 'Delegations', data: { Confirmed: res.filter(x => x.ok).length, 'Not confirmed': res.filter(x => !x.ok).length, Skipped: skipped.length } } });
          const bad = res.filter(x => !x.ok).length;
          return { summary: team.ok ? 'Team delegation script ran' : `${res.length - bad} confirmed, ${bad} not confirmed, ${skipped.length} skipped`, counts: { ok: res.length - bad, fail: bad, warn: skipped.length } };
        } },
      { id: 't0.forwarding', group: 'post', parallel: true, title: 'Post-forwarding check', desc: 'Each migrated source MailUser must forward (ExternalEmailAddress) to its target address.', scripts: ['forwardingCheck'],
        async run(ctx) {
          const w = ctx.w, dd = lc(w.settings.target.deliveryDomain);
          const rows = ctx.completed().map(u => ({ s: u.s, expected: [...new Set([lc(u.tSmtp), lc(u.t), dd && `${local(u.tSmtp || u.t)}@${dd}`].filter(Boolean))] }));
          const r = rows.length ? (await ctx.par('source', 'forwardingCheck', { rows }, 'rows', 'forwarding')).rows || [] : [];
          const m = new Map(r.map(x => [lc(x.u), x]));
          for (const u of ctx.completed()) { const x = m.get(lc(u.s)); u.fwdCheck = x; setU(u, 't0.forwarding', x?.ok ? 'ok' : 'fail', x?.ok ? x.actual : (x?.error || `Found ${x?.actual || 'nothing'}`)); }
          const bad = r.filter(x => !x.ok).length;
          ctx.report('forwarding', { title: 'Post-cutover forwarding check', columns: ['User', 'Type', 'Actual', 'Result', 'Error'], rows: r.map(x => ({ User: x.u, Type: x.type, Actual: x.actual, Result: x.ok ? 'OK' : 'Mismatch', Error: x.error || '' })), chart: { type: 'donut', label: 'Forwarding', data: { OK: r.length - bad, Mismatch: bad } } });
          return { summary: `${r.length - bad} forwarding correctly, ${bad} mismatched`, counts: { ok: r.length - bad, fail: bad } };
        } },
      { id: 't0.odbcheck', group: 'post', parallel: true, title: 'OneDrive provisioning check (decides the route)', desc: 'Read-only, for the mailboxes that completed: provisioned in the target -> 3rd party (Quest ODM); not provisioned -> 1st party (native move and monitor). Writes the Quest matching and collection files for the provisioned users.', scripts: ['odbCheck'], run: ctx => odbCheckTask(ctx, { final: true }) },
      { id: 't0.proofpoint', group: 'post', optional: true, title: 'Proofpoint check', desc: 'Sends the migrated users to the Okta / IDM workflow. Endpoint and key come from environment variables, never stored.', scripts: [],
        async run(ctx) { const users = ctx.completed().map(u => u.s); const r = await ctx.proofpoint(users, ctx.names.proofpoint); return { summary: `${users.length} user(s) sent as batch ${ctx.names.proofpoint}: ${r.status}`, counts: { ok: users.length } }; } },
      { id: 't0.palo', group: 'post', title: 'Palo mapping file', desc: 'Builds the Palo mapping file for the migrated users from the master map (columns in config/reports.json > palo.mapping). View it, download it, or upload a corrected copy.', scripts: [],
        async run(ctx) {
          const cfg = ctx.reportCfg('palo.mapping'), cols = cfg.columns || ['SourceUPN', 'TargetUPN', 'SourceSMTP', 'TargetSMTP', 'Region', 'MigrationState'];
          const val = (u, c) => ({ SourceUPN: u.s, TargetUPN: u.t, SourceSMTP: u.sSmtp || u.s, TargetSMTP: u.tSmtp || u.t, Region: u.region || ctx.w.settings.region, MigrationState: /^Completed/i.test(u.mig?.status) ? 'Success' : (u.mig?.status || '') }[c] ?? '');
          const rows = ctx.completed().map(u => Object.fromEntries(cols.map(c => [c, val(u, c)])));
          ctx.report('palo.mapping', { title: 'Palo mapping file', columns: cols, rows });
          return { summary: `${rows.length} row(s) written`, counts: { ok: rows.length } };
        } },
      { id: 't0.odbnative', group: 'odb', monitor: true, title: 'OneDrive 1st party: native move and monitor', desc: 'For users NOT provisioned in the target: uploads the identity map, starts Start-SPOCrossTenantUserContentMove, and checks until each is Success or Failed. Writes the ODB report and the ODBFIX list.', scripts: ['odbUploadMap', 'odbStartMoves', 'odbMoveState'],
        async run(ctx) {
          const w = ctx.w, s = w.settings, us = ctx.completed().filter(u => u.odb?.route === 'native');
          if (!us.length) return { summary: 'No users on the 1st party OneDrive route', skipped: true };
          const tid = s.source.tenantId || '';
          const mapRows = us.map(u => ({ User: 'User', 'Source Tenant ID': tid, SourceUserPrincipalName: u.s, TargetUserPrincipalName: u.t, 'Source Email Address': u.sSmtp || u.s, UserType: 'RegularUser' }));
          ctx.report('odb.identitymap', { title: 'OneDrive identity map', columns: Object.keys(mapRows[0]), rows: mapRows });
          if (!w.data.odbStarted) {
            await ctx.ps('target-spo', 'odbUploadMap', { csv: toCsv(mapRows, Object.keys(mapRows[0])).replace(/^﻿/, '') });
            const r = await ctx.par('source-spo', 'odbStartMoves', { rows: us.map(u => ({ s: u.s, t: u.t })), targetHost: s.target.myHostUrl }, 'rows', 'OneDrive moves');
            w.data.odbStarted = { at: new Date().toISOString(), started: (r.rows || []).filter(x => x.started).length }; ctx.save();
          }
          await ctx.poll(async () => {
            const r = await ctx.par('source-spo', 'odbMoveState', { users: us.map(u => u.s), targetHost: s.target.myHostUrl }, 'users', 'OneDrive move state');
            const m = new Map((r.rows || []).map(x => [lc(x.u), x]));
            for (const u of us) { const x = m.get(lc(u.s)); if (x) { u.odb.state = x.state; u.odb.err = x.error || ''; setU(u, 't0.odbnative', /^Success$/i.test(x.state) ? 'ok' : (/Fail/i.test(x.state) ? 'fail' : 'warn'), x.state); } }
            return us.every(u => /^(Success|Failed)$/i.test(u.odb.state || ''));
          });
          const rows = us.map(u => ({ User: 'User', SourceTenantID: tid, 'S-UserPrincipalName': u.s, 'T-UserPrincipalName': u.t, 'S-EmailAddress': u.sSmtp || u.s, UserType: 'RegularUser', DestinationDataLocation: 'XTENANT', MigrationState: u.odb.state, MoveJobId: '', ErrorMessage: u.odb.err || '', FinishedDate: '', TimeStamp: new Date().toISOString(), TriggeredBy: ctx.by }));
          const ok = rows.filter(r => /^Success$/i.test(r.MigrationState)).length;
          ctx.report('odb.monitor', { title: 'OneDrive 1st party report', columns: COLS.odbMon, rows, chart: { type: 'donut', label: 'OneDrive moves', data: { Success: ok, Failed: rows.length - ok } } });
          ctx.report('odb.fix', { title: 'ODBFIX (failed OneDrive moves)', columns: COLS.odbMon, rows: rows.filter(r => !/^Success$/i.test(r.MigrationState)) });
          return { summary: `${ok} moved, ${rows.length - ok} failed`, counts: { ok, fail: rows.length - ok } };
        } },
      { id: 't0.questodb', group: 'odb', optional: true, gate: 'handoff', title: 'OneDrive 3rd party: Quest ODM finalise', desc: 'For users already provisioned in the target: runs the team Quest finalise script headless (wave Settings > Team scripts) and waits for you to confirm. The matching files are ready under Reports.', scripts: ['teamScript'],
        async run(ctx) {
          const q = ctx.completed().filter(u => u.odb?.route === 'quest');
          if (!q.length) return { summary: 'No provisioned OneDrives: nothing for Quest', skipped: true };
          const r = await ctx.teamScript('questFinalise', { Collection: ctx.names.collection, Users: q.map(u => u.t) });
          return { summary: r.ok ? `Quest finalise ran for ${q.length} user(s)` : `${q.length} user(s) ready for Quest finalise. ${r.message}`, counts: { warn: q.length } };
        } },
      { id: 't0.enp', optional: true, gate: 'handoff', title: 'Endpoint (ENP): groups, devices, DUA switch, group removal', desc: 'The ENP input file is ready (Reports > ENP input). Runs the team endpoint script 1 headless when its path is set (it chains 2 to 4); confirm here when done.', scripts: ['teamScript'],
        async run(ctx) { const r = await ctx.teamScript('enp', {}); return { summary: r.ok ? 'Endpoint script ran' : `ENP file ready. ${r.message}`, counts: { ok: ctx.completed().length } }; } },
      { id: 't0.report', title: 'Wave report and runbook evidence', desc: 'Final wave summary (Teams + email to the hierarchy) and the runbook evidence pack.', scripts: [],
        async run(ctx) {
          const w = ctx.w, c = ctx.completed().length;
          const r = await ctx.notify('reportReady', { title: `T-0 complete: ${w.name}`, text: `${c} mailbox(es) cut over. Delegations: ${w.tasks['t0.delegations']?.summary || '-'}. OneDrive: ${w.tasks['t0.odbnative']?.summary || '-'}. Forwarding: ${w.tasks['t0.forwarding']?.summary || '-'}.`, attach: ['cutover', 'delegations.reapply', 'forwarding', 'odb.monitor'], to: 'hierarchy', phase: 't0' });
          return { summary: `Wave closed. ${r.summary}`, counts: { ok: c } };
        } },
    ]
  },
];

const TASKS = PHASES.flatMap(p => p.tasks.map(t => ({ ...t, phase: p.id, phaseLabel: p.label })));
const taskById = id => { for (const p of PHASES) for (const t of p.tasks) if (t.id === id) return Object.assign(t, { phase: p.id, phaseLabel: p.label }); return null; };

module.exports = { PHASES, TASKS, taskById, COLS, included, setU };
