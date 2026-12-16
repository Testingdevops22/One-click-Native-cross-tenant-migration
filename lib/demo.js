'use strict';
/* Demo mode: a made-up team (1 manager, 1 lead, 6 engineers) and Contoso -> Fabrikam waves placed so that TODAY has
   a T-14, a T-10, a T-4 and a T-0 at once (the "chaos day"). Simulated PowerShell results with planted problems so every
   rule, gate, chart and alert shows. Nothing here touches a tenant. */
const { lc, ymdLocal, addDays } = require('./util');

const FIRST = ['Adele', 'Alex', 'Diego', 'Grady', 'Henrietta', 'Isaiah', 'Johanna', 'Joni', 'Lee', 'Lidia', 'Lynne', 'Megan', 'Miriam', 'Nestor', 'Patti', 'Pradeep', 'Ravi', 'Sofia', 'Tomas', 'Uma', 'Victor', 'Wen', 'Yusuf', 'Zara'];
const LAST = ['Vance', 'Wilber', 'Siciliani', 'Archie', 'Mueller', 'Langer', 'Lorenz', 'Sherman', 'Gu', 'Holloway', 'Robbins', 'Bowen', 'Graham', 'Wilke', 'Fernandez', 'Gupta'];
const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

function demoTeam() {
  const p = (id, name, role, parent, title) => ({ id, name, email: `${name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/\.+$/, '')}@demo.local`, role, parent, title, demo: true });
  return [
    p('pm-anshul', 'Anshul Khare', 'manager', null, 'Project Manager'),
    p('sa-himanshu', 'Himanshu', 'lead', 'pm-anshul', 'Solution Architect'),
    p('se-priyanshu', 'Priyanshu Upadhyay', 'lead', 'sa-himanshu', 'Sr. Engineer'),
    p('eng-poornima', 'Poornima', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-rohit', 'Rohit', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-anchal', 'Anchal', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-julie', 'Julie', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-vikram', 'Vikram', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-roshan', 'Roshan', 'engineer', 'se-priyanshu', 'Migration Engineer'),
    p('eng-bhairavi', 'Bhairavi', 'engineer', 'se-priyanshu', 'Migration Engineer'),
  ];
}

function demoUsers(region, n, seed) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = FIRST[(i + seed) % FIRST.length], l = LAST[(i * 7 + seed) % LAST.length], a = `${f}.${l}${i > 20 ? i : ''}`.toLowerCase();
    out.push({ s: `${a}@contoso.com`, t: `${a}@fabrikam.com`, sSmtp: `${a}@contoso.com`, tSmtp: `${a}@fabrikam.com`, region });
  }
  return out;
}
const demoSettings = (batch, sub, region) => ({
  tooling: '1st', batch, subBatch: sub, region, batchMax: 250, signIn: 'device', workers: 4, pollSeconds: 60,
  source: { tenant: 'contoso.onmicrosoft.com', tenantId: '00000000-0000-0000-0000-00000000c0de', spoAdminUrl: 'https://contoso-admin.sharepoint.com', myHostUrl: 'https://contoso-my.sharepoint.com', eligibleGroup: 'Migration.Eligible.Users@contoso.onmicrosoft.com' },
  target: { tenant: 'fabrikam.onmicrosoft.com', tenantId: '00000000-0000-0000-0000-0000000fab1c', spoAdminUrl: 'https://fabrikam-admin.sharepoint.com', myHostUrl: 'https://fabrikam-my.sharepoint.com', migrationEndpoint: 'Contoso-T2T', deliveryDomain: 'fabrikam.mail.onmicrosoft.com' },
  pim: { source: ['Exchange Recipient Administrator', 'SharePoint Administrator', 'Global Reader'], target: ['Exchange Recipient Administrator', 'SharePoint Administrator', 'Microsoft 365 Migration Administrator'], hours: 8 },
  teamScriptsDir: '', teamScripts: {}
});

/* waves placed around today; `progress` pre-fills the earlier phases so the screens are realistic */
function demoWaves() {
  const today = ymdLocal();
  return [
    { name: 'MASS040-001 EU', batch: 'MASS040', sub: '001', region: 'EU', t0: addDays(today, 14), owner: 'se-priyanshu', assign: { t14: 'eng-poornima', t10: 'eng-poornima', t4: 'eng-rohit', t3: 'eng-rohit', t0: 'eng-poornima' }, n: 48, seed: 1, upto: null },
    { name: 'MASS041-002 AMERICAS', batch: 'MASS041', sub: '002', region: 'AMERICAS', t0: addDays(today, 10), owner: 'se-priyanshu', assign: { t14: 'eng-vikram', t10: 'eng-vikram', t4: 'eng-julie', t3: 'eng-julie', t0: 'eng-vikram' }, n: 40, seed: 5, upto: 't14' },
    { name: 'MASS038-001 INDIA', batch: 'MASS038', sub: '001', region: 'INDIA', t0: addDays(today, 4), owner: 'se-priyanshu', assign: { t14: 'eng-roshan', t10: 'eng-roshan', t4: 'eng-anchal', t3: 'eng-anchal', t0: 'eng-roshan' }, n: 36, seed: 9, upto: 't10' },
    { name: 'MASS036-003 EU', batch: 'MASS036', sub: '003', region: 'EU', t0: today, owner: 'se-priyanshu', assign: { t14: 'eng-julie', t10: 'eng-julie', t4: 'eng-bhairavi', t3: 'eng-bhairavi', t0: 'eng-bhairavi' }, n: 30, seed: 13, upto: 't3' },
  ];
}

const idx = (u, w) => w.users.findIndex(x => [x.s, x.t, x.sSmtp, x.tSmtp].some(y => lc(y) === lc(u)));
const guid = (i, salt = 'a') => `${(i + 1).toString(16).padStart(8, '0')}-${salt}${salt}${salt}${salt}-4c1f-9b2e-${(i * 7919).toString(16).padStart(12, '0')}`;
/* planted problems, by position in the wave */
const trait = (i, n) => ({ noLicence: i === 3, noT2T: i === 11 % n, hold: i === 6, guid: i === 9 % n, noMailbox: i === 14 % n, notInGroup: i === 17 % n, extMail: i === 21 % n, shared: i === 5, failSync: i === 8, approval: i === 12 % n, fwdBad: i === 10, odbProv: i % 6 === 2, noOdb: i === 13 % n, delegFail: false });

function simulate(side, key, P, w) {
  const d = (w.data._demo = w.data._demo || { polls: {} }), n = w.users.length;
  switch (key) {
    case 'signIn': return { account: side === 'source' ? 'engineer.admin@contoso.onmicrosoft.com' : 'engineer.admin@fabrikam.onmicrosoft.com', tenantId: side === 'source' ? w.settings.source.tenantId : w.settings.target.tenantId, tenantName: side === 'source' ? 'Contoso' : 'Fabrikam', domains: [side === 'source' ? 'contoso.com' : 'fabrikam.com'], graphVersion: '2.32.0' };
    case 'env': return { ps: '7.4.6', modules: { ExchangeOnlineManagement: '3.7.1', 'Microsoft.Graph.Authentication': '2.32.0', 'Microsoft.Online.SharePoint.PowerShell': '16.0.25012.12000', odmapi: '1.9.2' }, graphVersions: ['2.32.0'] };
    case 'pim': return { roles: P.roles.map((r, k) => k === 0 ? { role: r, state: 'active', start: new Date(Date.now() - 50 * 60e3).toISOString(), until: new Date(Date.now() + 190 * 60e3).toISOString() } : { role: r, state: 'activated', status: 'Provisioned', hours: P.hours || 8 }) };
    case 'pimStatus': return { roles: [] };
    case 'connectExo': return { exo: true, account: P.upn }; case 'connectSpo': return { spo: true }; case 'connectWorker': return { ok: true };
    case 'compatibility': return { compatibility: 'Compatible', trust: 'GoodToProceed' };
    case 'groupMembers': return { members: w.users.filter((u, i) => !trait(i, n).notInGroup).map(u => u.s) };
    case 'preflightSource': {
      const rows = [], dl = [];
      for (const u of P.users) { const i = idx(u, w), t = trait(i, n); const name = u.split('@')[0].split('.').map(x => x[0].toUpperCase() + x.slice(1)).join(' ');
        if (t.noMailbox) { rows.push({ u, found: false, error: `The operation couldn't be performed because object '${u}' couldn't be found on 'contoso.onmicrosoft.com'.` }); continue; }
        const bytes = Math.round((1.5 + (hash(u) % 220) / 10) * 1073741824);
        rows.push({ u, found: true, name, type: t.shared ? 'SharedMailbox' : 'UserMailbox', guid: guid(i), archiveGuid: '00000000-0000-0000-0000-000000000000', archive: false, autoExpand: false, ldn: `/o=ExchangeLabs/ou=Exchange Administrative Group (FYDIBOHF23SPDLT)/cn=Recipients/cn=${(hash(u) % 1e8).toString(16)}-${u.split('@')[0]}`,
          addresses: [`SMTP:${u}`, `smtp:${u.split('@')[0]}@contoso.mail.onmicrosoft.com`], lit: t.hold, holds: [], delayHold: false, primary: u, fwdSmtp: '', fwd: '', deliverAndFwd: false, sendOnBehalf: [],
          size: `${(bytes / 1073741824).toFixed(2)} GB (${bytes.toLocaleString('en-US')} bytes)`, deletedSize: `${(bytes / 9e9).toFixed(2)} GB`, items: 3000 + hash(u) % 60000, deletedItems: hash(u) % 4000, mailboxGuid: guid(i), bytes,
          skus: t.noLicence ? [] : ['SPE_E3'], exchangePlan: !t.noLicence });
        if (i % 7 === 0 && w.users[i + 1]) { dl.push({ owner: u, delegate: w.users[i + 1].s, right: 'FullAccess' }, { owner: u, delegate: w.users[i + 1].s, right: 'SendOnBehalf' }); }
        if (i % 9 === 4) dl.push({ owner: u, delegate: 'reception@contoso.com', right: 'SendAs' });
        if (t.shared && w.users[i + 2]) dl.push({ owner: u, delegate: w.users[i + 2].s, right: 'SendAs' });
      }
      return { side: 'source', rows, delegations: dl };
    }
    case 'preflightTarget': return { side: 'target', rows: P.users.map(u => { const i = idx(u, w), t = trait(i, n), src = w.users[i]?.s;
      return { u, found: true, type: 'MailUser', primary: u, guid: t.guid ? guid(999) : guid(i), archiveGuid: '00000000-0000-0000-0000-000000000000',
        addresses: [`SMTP:${u}`, `X500:/o=ExchangeLabs/ou=Exchange Administrative Group (FYDIBOHF23SPDLT)/cn=Recipients/cn=${(hash(src) % 1e8).toString(16)}-${String(src).split('@')[0]}`],
        external: t.extMail ? 'someone.else@contoso.com' : src, targetAddress: `SMTP:${t.extMail ? 'someone.else@contoso.com' : src}`, skus: ['SPE_E3', ...(t.noT2T ? [] : ['Cross_tenant_user_data_migration'])], exchangePlan: true, t2tPlan: !t.noT2T }; }) };
    case 'createBatch': return { name: P.name, status: 'Syncing' };
    case 'sourceStats': return { rows: P.users.map(u => { const b = Math.round((1.5 + (hash(u) % 220) / 10) * 1073741824); return { u, size: `${(b / 1073741824).toFixed(2)} GB (${b.toLocaleString('en-US')} bytes)`, deletedSize: `${(b / 9e9).toFixed(2)} GB`, items: 3000 + hash(u) % 60000, deletedItems: hash(u) % 4000 }; }) };
    case 'inProgress': {
      const cutAge = w.data.cutoverSent ? Date.now() - Date.parse(w.data.cutoverSent) : 0;
      return { rows: P.users.map(u => { const i = idx(u, w), t = trait(i, n), h = hash(u);
        const base = { u, created: new Date(Date.now() - 6 * 864e5).toISOString(), updated: new Date().toISOString(), badLimit: '10', largeLimit: '0', lastSync: new Date(Date.now() - (h % 300) * 60e3).toISOString(), queued: '00:12:04', inProgress: '02:41:19', synced: '1.03:12:00' };
        if (w.data.cutoverSent) { const done = cutAge > 3500 || i % 3; return { ...base, status: done ? 'Completed' : 'Completing', state: done ? 'Completed' : 'Completing', pct: done ? 100 : 97, bytes: `${(h % 9000) + 900} MB`, skipped: 0, syncedItems: 3000 + h % 60000 }; }
        if (t.failSync) return { ...base, status: 'Failed', state: 'Failed', pct: 42, bytes: `${(h % 900) + 100} MB`, skipped: 0, errorSummary: 'TooManyBadItemsPermanentException', error: 'The job encountered too many bad items (112). It has failed.', errorCode: '-2146233088', errorType: 'TooManyBadItemsPermanentException', errorTime: new Date().toISOString() };
        if (t.approval) return { ...base, status: 'NeedsApproval', state: 'Synced (needs approval of skipped items)', pct: 95, bytes: `${(h % 9000) + 900} MB`, skipped: 37 };
        const syncing = h % 5 === 0 && !w.data.final; return { ...base, status: syncing ? 'Syncing' : 'Synced', state: syncing ? 'Syncing' : 'Synced', pct: syncing ? 60 + h % 30 : 95, bytes: `${(h % 9000) + 900} MB`, skipped: h % 4, syncedItems: 3000 + h % 60000 }; }) };
    }
    case 'approveSkipped': return { rows: P.users.map(u => ({ u, before: 'NeedsApproval', after: 'Synced', action: 'ApprovedSkippedItems' })) };
    case 'removeMigrationUsers': return { rows: P.users.map(u => ({ u, removed: true })) };
    case 'completeBatch': return { ok: true };
    case 'reapplyDelegations': return { rows: P.rows.map(r => ({ ...r, ok: true, message: '' })) };
    case 'forwardingCheck': return { rows: P.rows.map(r => { const i = idx(r.s, w), t = trait(i, n); const want = r.expected[0]; return { u: r.s, type: 'MailUser', actual: t.fwdBad ? want.replace('@fabrikam.com', '@contoso.mail.onmicrosoft.com') : want, ok: !t.fwdBad }; }) };
    case 'odbCheck': return { rows: P.rows.map(r => { const i = idx(r.u, w), t = trait(i, n); const tgt = /fabrikam/.test(r.url); return { u: r.u, url: r.url, exists: tgt ? t.odbProv : !t.noOdb }; }) };
    case 'odbUploadMap': return { ok: true };
    case 'odbStartMoves': return { rows: P.rows.map(r => ({ u: r.s, started: true })) };
    case 'odbMoveState': { const c = (d.polls.odb = (d.polls.odb || 0) + 1); return { rows: P.users.map(u => ({ u, state: c >= 3 ? (hash(u) % 11 === 0 ? 'Failed' : 'Success') : (c === 2 ? 'InProgress' : 'Queued'), error: c >= 3 && hash(u) % 11 === 0 ? 'Target OneDrive was not ready' : '' })) }; }
    case 'teamScript': return { ok: true };
    default: return {};
  }
}

module.exports = { simulate, demoTeam, demoUsers, demoSettings, demoWaves };
