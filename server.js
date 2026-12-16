#!/usr/bin/env node
'use strict';
/* One-Click Migration v2 - hub server. Zero npm dependencies, Node 18+.
   One hub for the whole team: engineers sign in with Microsoft (Entra ID), work waves phase by phase, managers watch live.
   Environment:
     OC_PORT (4370)  OC_HOST (127.0.0.1; use 0.0.0.0 to serve the team, with TLS)  OC_DATA (./data)  OC_DOCS (./docs)
     OC_TLS_PFX + OC_TLS_PASS   serve HTTPS (needed for Entra sign-in when not on localhost)
     OC_AUTH_SECRET             Entra app client secret (hub sign-in)      OC_MAIL_SECRET   mail app secret (alerts)
     ANTHROPIC_API_KEY          optional: Claude answers in the AI PM      PROOFPOINT_ENDPOINT / PROOFPOINT_API_KEY
     OC_DEMO=1                  seed the demo team and waves on first start (default when auth mode is demo) */
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawn } = require('child_process');
const { Store } = require('./lib/store'), { Auth } = require('./lib/auth'), { Runner } = require('./lib/runner'), { AgentHub } = require('./lib/agentlink'), { Notifier } = require('./lib/notify');
const { Engine } = require('./lib/engine'), { Docs } = require('./lib/docs'), { makeTools } = require('./lib/tools'), MCP = require('./lib/mcp'), AI = require('./lib/ai');
const PIM = require('./lib/pim'), BATCH = require('./lib/batching'), SCHED = require('./lib/schedule'), RUNBOOK = require('./lib/runbook'), DEMO = require('./lib/demo'), PS = require('./lib/ps'), RULES = require('./lib/rules');
const { PHASES, taskById } = require('./lib/phases'); const CAL = require('./lib/calendar');
const { lc, id, csvObjects, toCsv, ymdLocal, addDays, parseCsv } = require('./lib/util'); const { writeXlsx } = require('./lib/xlsx');

const ROOT = __dirname, PUB = path.join(ROOT, 'public');
const store = new Store(process.env.OC_DATA || path.join(ROOT, 'data'));
const docs = new Docs(process.env.OC_DOCS || path.join(ROOT, 'docs'));
const PORT = Number(process.env.OC_PORT || 4370), HOST = process.env.OC_HOST || '127.0.0.1';
const TLS = process.env.OC_TLS_PFX ? { pfx: fs.readFileSync(process.env.OC_TLS_PFX), passphrase: process.env.OC_TLS_PASS || '' } : null;

/* ---------------- live events (SSE) ---------------- */
const clients = new Set();
function emit(ev) { const s = `data: ${JSON.stringify(ev)}\n\n`; for (const c of clients) { if (ev.person && ev.person !== c.pid) continue; try { c.res.write(s); } catch { } } }

const auth = new Auth(store);
const runner = new Runner({ root: ROOT, dataDir: store.dir, emit, hub: () => store.hub() });
const agents = new AgentHub({ emit }); runner.agents = agents;
agents.onChange = (pid, online) => { runner.agentChanged(pid, online); const st = agents.status(pid); store.activity({ person: pid, action: online ? 'agent.online' : 'agent.offline', text: online ? `Connected their VM (${st.host || 'sub-hub'}): PowerShell now runs there` : `VM ${st.host || ''} went offline: PowerShell runs on the hub` }); };
agents.onExit = (pid, key) => runner.agentExit(pid, key);
const notifier = new Notifier(store, emit);
const engine = new Engine({ store, runner, notifier, emit, root: ROOT });
const app = { store, engine, docs, emit }; app.tools = makeTools(app);

/* ---------------- first start ---------------- */
if (!fs.existsSync(store.f('hub.json'))) { const h = store.defaultHub(); if (process.env.OC_AUTH_MODE === 'entra') h.auth.mode = 'entra'; store.saveHub(h); }
if (process.env.OC_SIGNIN === 'pick') { const h = store.hub(); if (h.auth.mode !== 'demo') { h.auth.mode = 'demo'; store.saveHub(h); } console.log('  ! -PickPerson: Microsoft sign-in switched off, the person picker is back. Turn Entra ID on again in Settings when ready.'); }
{ const h = store.hub(); if (h.auth.mode === 'entra' && (!h.auth.tenantId || !h.auth.clientId)) { h.auth.mode = 'demo'; store.saveHub(h); console.log('  ! Microsoft sign-in was switched on without a tenant ID and client ID: back to the person picker so nobody is locked out.'); } }
const LIVE = process.env.OC_LIVE === '1';
async function seedDemo() {
  const hub = store.hub();
  if (!store.people().length && hub.auth.mode === 'entra') { try { const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'team.json'), 'utf8')); const ppl = (t.people || []).filter(p => p.name); if (ppl.length) { store.savePeople(ppl.map(p => ({ ...p, email: lc(p.email || ''), demo: false }))); console.log(`  Team loaded from config/team.json (${ppl.length} people)`); } } catch { } }
  if (LIVE && !store.people().length) { store.savePeople(DEMO.demoTeam().map(p => ({ ...p, demo: false }))); console.log('  Live mode: team loaded, no sample waves'); }
  if (LIVE) return;
  if (store.people().length || hub.auth.mode !== 'demo' && process.env.OC_DEMO !== '1') return;
  console.log('  Seeding the demo team and waves...');
  store.savePeople(DEMO.demoTeam());
  const lead = store.person('se-priyanshu');
  for (const d of DEMO.demoWaves()) {
    const w = { id: store.newWaveId(), name: d.name, demo: true, created: new Date().toISOString(), t0: d.t0, owner: d.owner, assign: d.assign, settings: DEMO.demoSettings(d.batch, d.sub, d.region), users: DEMO.demoUsers(d.region, d.n, d.seed), tasks: {}, findings: [], approvals: [], data: { _fast: true }, reports: {}, evidence: [] };
    store.saveWave(w);
    const order = ['t14', 't10', 't4', 't3']; const upto = d.upto ? order.indexOf(d.upto) : -1;
    for (let i = 0; i <= upto; i++) {
      const ph = order[i], who = store.person(d.assign[ph]) || lead;
      if (ph === 't3') w.data.removeList = [w.users[w.users.length - 1].s, w.users[w.users.length - 2].s];
      for (let guard = 0; guard < 6; guard++) {
        await engine.runPhase(w, ph, who);
        const waiting = PHASES.find(p => p.id === ph).tasks.find(t => w.tasks[t.id]?.state === 'waiting');
        if (!waiting) break;
        await engine.act(w, waiting.id, 'approve', lead, { note: 'Seeded demo approval', thenRun: false });
      }
    }
    delete w.data._fast; store.saveWave(w);
  }
  const today = ymdLocal(), at = (h, m) => { const x = new Date(); x.setHours(h, m, 0, 0); return x.toISOString(); };
  const acts = [['eng-poornima', 9, 2, 'signin'], ['eng-rohit', 9, 11, 'signin'], ['eng-vikram', 9, 25, 'signin'], ['eng-bhairavi', 8, 48, 'signin'], ['eng-roshan', 9, 40, 'signin'], ['eng-julie', 9, 5, 'signin'], ['se-priyanshu', 8, 55, 'signin'], ['sa-himanshu', 9, 20, 'signin'], ['pm-anshul', 9, 30, 'signin']];
  for (const [p, h, m, a] of acts) if (new Date(at(h, m)) < new Date()) store.append('activity.jsonl', { at: at(h, m), person: p, action: a, text: 'Signed in with Microsoft (demo)' });
  store.events().length || store.saveEvents([{ id: id(4), date: addDays(today, 2), title: 'Change Advisory Board: MASS038 cutover approval', assignee: 'sa-himanshu', notes: 'Bring T-4 in-progress report' }, { id: id(4), date: addDays(today, 7), title: 'Freeze window: no cutovers (quarter end)', assignee: null }]);
  console.log('  Demo ready.');
}

/* ---------------- demo presence (so the team view is alive) ---------------- */
function presence(p) {
  const real = engine.presenceOf(p.id); if (real.status !== 'offline' || !p.demo) return real;
  const h = new Date().getHours(), seed = [...p.id].reduce((a, c) => a + c.charCodeAt(0), 0);
  if (p.id === 'eng-anchal') return { status: 'offline', activeMinutesToday: 0, view: null };
  const waves = store.listWaves().filter(w => w.demo && Object.values(w.assign || {}).includes(p.id));
  const st = ['working', 'online', 'online', 'away', 'working'][(seed + h) % 5];
  return { status: st, last: new Date(Date.now() - ((seed * 7) % 9) * 60e3).toISOString(), wave: waves[0]?.id, view: waves[0] ? 'wave' : 'today', activeMinutesToday: 60 + (seed * 13) % 240, simulated: true };
}

/* ---------------- HTTP helpers ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.ico': 'image/x-icon' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' };
const send = (res, code, body, type = 'application/json', extra = {}) => { res.writeHead(code, { 'Content-Type': type, ...SEC, ...extra }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const download = (res, name, type, data) => send(res, 200, data, type, { 'Content-Disposition': `attachment; filename="${name.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
const readBody = (req, max = 30e6) => new Promise((res, rej) => { const parts = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { rej(new Error('Request too large')); req.destroy(); } else parts.push(d); }); req.on('end', () => { const b = Buffer.concat(parts).toString('utf8'); try { res(b ? JSON.parse(b) : {}); } catch { rej(new Error('Bad JSON')); } }); });
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const need = (c, code, msg) => { if (!c) throw new HttpError(code, msg); };
const isLead = p => ['lead', 'manager'].includes(p.role);
const pub = p => p && ({ id: p.id, name: p.name, email: p.email, role: p.role, parent: p.parent || null, title: p.title || '', disabled: !!p.disabled, demo: !!p.demo, lastSignIn: p.lastSignIn || null, agent: agents.status(p.id), tokens: (p.tokens || []).map(t => ({ id: t.id, kind: t.kind || 'mcp', label: t.label, at: t.at })) });
const hubPublic = h => { const c = JSON.parse(JSON.stringify(h)); for (const k of Object.keys(c.notify?.teams?.webhooks || {})) if (c.notify.teams.webhooks[k]) c.notify.teams.webhooks[k] = '•••' + c.notify.teams.webhooks[k].slice(-6); return c; };
function importUsers(text) {
  const { columns, rows } = csvObjects(text); const h = columns.map(x => lc(x).replace(/[\s_]/g, ''));
  const col = (...ks) => columns[h.findIndex(x => ks.includes(x))];
  const S = col('s-userprincipalname', 'sourceupn', 'sourceuserprincipalname', 'source'), T = col('t-userprincipalname', 'targetupn', 'targetuserprincipalname', 'target');
  const Ss = col('s-primarysmtp', 's-mail', 'primarysmtp', 'sourceemail', 'sourcesmtp', 's-primarysmtpaddress'), Ts = col('t-primarysmtp', 't-mail', 'targetemail', 'targetsmtp', 't-primarysmtpaddress'), R = col('region');
  need(S && T, 400, 'Need source and target UPN columns, e.g. S-UserPrincipalName and T-UserPrincipalName. Found: ' + columns.join(', '));
  return rows.map(r => ({ s: r[S], t: r[T], sSmtp: Ss ? r[Ss] : '', tSmtp: Ts ? r[Ts] : '', region: R ? r[R] : '' })).filter(u => u.s || u.t);
}
function canEditWave(me, w) { return isLead(me) || w.owner === me.id || Object.values(w.assign || {}).includes(me.id); }

/* ---------------- routes ---------------- */
async function route(req, res, u, P, me) {
  const M = req.method, body = () => readBody(req);

  if (P === '/api/heartbeat' && M === 'POST') { engine.heartbeat(me, await body()); return send(res, 200, { ok: true }); }
  if (P === '/api/home' && M === 'GET') {
    const day = ymdLocal(), mine = CAL.dueFor(store, me.id, day), waves = store.listWaves().filter(w => !w.archived).map(w => engine.publicWave(w, false)).sort((a, b) => String(a.t0).localeCompare(String(b.t0)));
    const todayAll = CAL.allEvents(store, { from: day, to: day }).filter(e => e.kind === 'phase');
    const team = isLead(me) ? store.subtree(me.id).filter(x => x !== me.id).map(x => store.person(x)).filter(Boolean).map(p => ({ ...pub(p), presence: presence(p) })) : [];
    return send(res, 200, { day, mine, todayAll, waves, team, activity: store.activityFor(isLead(me) ? store.subtree(me.id) : [me.id], 60).filter(a => a.action !== 'phase.run').slice(0, 14) });
  }
  if (P === '/api/waves' && M === 'GET') return send(res, 200, store.listWaves().map(w => engine.publicWave(w, false)).sort((a, b) => String(a.t0).localeCompare(String(b.t0))));
  if (P === '/api/waves' && M === 'POST') {
    need(isLead(me), 403, 'Only leads and managers create waves.'); const b = await body(); const hub = store.hub();
    const w = { id: store.newWaveId(), name: b.name || `${b.batch || 'MASS'}-${b.subBatch || '001'} ${(b.region || '').toUpperCase()}`.trim(), demo: !!b.demo, created: new Date().toISOString(), t0: b.t0 || addDays(ymdLocal(), 14), owner: b.owner || me.id, assign: b.assign || {},
      settings: { ...JSON.parse(JSON.stringify(hub.defaults)), batch: b.batch || '', subBatch: b.subBatch || '001', region: (b.region || '').toUpperCase(), workers: hub.parallel?.defaultWorkers || 1, teamScripts: {} }, users: [], tasks: {}, findings: [], approvals: [], data: {}, reports: {}, evidence: [] };
    if (b.demo) { Object.assign(w.settings, DEMO.demoSettings(b.batch || 'MASS099', b.subBatch || '001', b.region || 'EU')); w.users = DEMO.demoUsers(w.settings.region, 40, 3); }
    store.saveWave(w); store.audit(w, { person: me.id, action: 'wave.create' }); store.activity({ person: me.id, action: 'wave.create', wave: w.id, waveName: w.name, text: `Created ${w.name} (T-0 ${w.t0})` }); emit({ type: 'waves' });
    return send(res, 200, engine.publicWave(w));
  }
  if (P === '/api/calendar' && M === 'GET') { const ev = CAL.allEvents(store, { from: u.searchParams.get('from'), to: u.searchParams.get('to'), people: u.searchParams.get('mine') ? [me.id] : null }); return send(res, 200, ev.map(e => ({ ...e, assigneeName: store.person(e.assignee)?.name || null }))); }
  if (P === '/api/calendar' && M === 'POST') { const b = await body(); need(/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') && b.title, 400, 'Date and title are needed'); const e = { id: id(4), date: b.date, title: String(b.title).slice(0, 200), assignee: b.assignee || null, notes: String(b.notes || '').slice(0, 1000), by: me.id }; store.saveEvents([...store.events(), e]); emit({ type: 'calendar' }); return send(res, 200, e); }
  const ce = /^\/api\/calendar\/(\w+)$/.exec(P); if (ce && M === 'DELETE') { store.saveEvents(store.events().filter(e => e.id !== ce[1])); emit({ type: 'calendar' }); return send(res, 200, { ok: true }); }
  if (P === '/api/team' && M === 'GET') { const ids = isLead(me) ? store.people().map(p => p.id) : [me.id, ...store.chain(me.id).map(p => p.id)]; return send(res, 200, ids.map(i => store.person(i)).filter(Boolean).map(p => ({ ...pub(p), presence: presence(p), due: CAL.dueFor(store, p.id) }))); }
  if (P === '/api/people' && M === 'POST') { need(isLead(me), 403, 'Only leads and managers add people.'); const b = await body(); need(/@/.test(b.email || ''), 400, 'Email needed'); need(me.role === 'manager' || (b.role || 'engineer') === 'engineer', 403, 'Leads can add engineers only.'); const p = store.upsertPerson({ id: 'u-' + id(4), email: lc(b.email), name: b.name || b.email, role: b.role || 'engineer', parent: b.parent || me.id, title: b.title || '' }); store.activity({ person: me.id, action: 'people.add', text: `Added ${p.name} (${p.role})` }); return send(res, 200, pub(p)); }
  const pm = /^\/api\/people\/([\w-]+)$/.exec(P);
  if (pm && M === 'PUT') { const b = await body(); const all = store.people(); const p = all.find(x => x.id === pm[1]); need(p, 404, 'No such person');
    need(me.role === 'manager' || (me.role === 'lead' && p.role === 'engineer' && !b.role), 403, 'Only a manager can change roles; leads can move engineers.');
    if (b.email !== undefined && b.email !== '') { const em = lc(String(b.email).trim()); need(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em), 400, 'That email does not look right.'); need(!all.some(x => x.id !== p.id && lc(x.email) === em), 400, 'Another person already has that email.'); p.email = em; delete p.oid; }
    for (const k of ['name', 'title', 'parent', 'role', 'disabled']) if (k in b) p[k] = b[k]; store.savePeople(all); emit({ type: 'team' }); return send(res, 200, pub(p)); }
  if (P === '/api/activity' && M === 'GET') { let ids = isLead(me) ? store.subtree(me.id) : [me.id]; const who = u.searchParams.get('person'); if (who) { need(ids.includes(who), 403, 'Not in your team'); ids = [who]; } return send(res, 200, store.activityFor(ids, Math.min(Number(u.searchParams.get('limit')) || 200, 1000)).map(a => ({ ...a, name: store.person(a.person)?.name }))); }
  if (P === '/api/notifications' && M === 'GET') return send(res, 200, store.tail('notify.jsonl', 60, r => isLead(me) || (r.to || []).includes(me.id)));
  if (P === '/api/hub' && M === 'GET') { need(isLead(me), 403, 'Leads and managers only'); return send(res, 200, { hub: hubPublic(store.hub()), env: { mailSecret: !!process.env[store.hub().notify?.email?.secretEnv || 'OC_MAIL_SECRET'], authSecret: !!process.env.OC_AUTH_SECRET, aiKey: !!process.env[store.hub().ai?.keyEnv || 'ANTHROPIC_API_KEY'], proofpoint: !!process.env.PROOFPOINT_ENDPOINT }, runbook: RUNBOOK.mapStatus(ROOT), pwsh: runner.PWSH?.version || null, winps: runner.WINPS?.version || null, os: `${os.type()} ${os.release()}`, node: process.version, data: store.dir, docs: docs.dir } ); }
  if (P === '/api/auth/check' && M === 'GET') { need(isLead(me), 403, 'Leads and managers only'); const a = store.hub().auth || {}; const checks = []; const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const base = store.hub().publicUrl ? String(store.hub().publicUrl).replace(/\/+$/, '') : `${(TLS || req.headers['x-forwarded-proto'] === 'https') ? 'https' : 'http'}://${req.headers.host}`; const redirect = a.redirectUri || `${base}/auth/callback`;
    checks.push({ name: 'Directory (tenant) ID', ok: guid.test(a.tenantId || '') || /\./.test(a.tenantId || ''), detail: a.tenantId || 'Not set: copy it from the app registration Overview page.' });
    checks.push({ name: 'Application (client) ID', ok: guid.test(a.clientId || ''), detail: a.clientId || 'Not set: copy it from the app registration Overview page.' });
    checks.push({ name: 'Client secret (OC_AUTH_SECRET)', ok: !!process.env[a.secretEnv || 'OC_AUTH_SECRET'], detail: process.env[a.secretEnv || 'OC_AUTH_SECRET'] ? 'Found in the hub environment.' : 'Not set on the hub. Set the environment variable, then restart the hub.' });
    const isHttps = /^https:\/\//.test(redirect), local = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(redirect);
    checks.push({ name: 'Redirect URI to register (platform: Web)', ok: isHttps || local, warn: local, detail: redirect + (isHttps ? '' : local ? ' (works only on this machine; the team needs the HTTPS address)' : ' (Entra ID needs HTTPS here: start the hub with -Pfx, and set Settings > Hub address)') });
    if (a.tenantId) { try { const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(a.tenantId)}/v2.0/.well-known/openid-configuration`); const j = await r.json(); checks.push({ name: 'Tenant reachable from the hub', ok: r.ok && !!j.issuer, detail: r.ok ? `Issuer ${j.issuer}` : (j.error_description || `HTTP ${r.status}`).slice(0, 200) }); } catch (e) { checks.push({ name: 'Tenant reachable from the hub', ok: false, detail: `${e.message}: the hub must reach login.microsoftonline.com (proxy/firewall).` }); } }
    const ppl = store.people().filter(p => !p.disabled); const withEmail = ppl.filter(p => p.email && !/@demo\.local$/i.test(p.email));
    checks.push({ name: 'Team members with a sign-in email', ok: withEmail.length === ppl.length, warn: withEmail.length < ppl.length, detail: `${withEmail.length} of ${ppl.length}. ${withEmail.length < ppl.length ? 'Others can still match by full name on their first sign-in; add emails on the Team page to be sure: ' + ppl.filter(p => !withEmail.includes(p)).map(p => p.name).join(', ') : ''}` });
    return send(res, 200, { checks, redirect }); }
  if (P === '/api/hub' && M === 'PUT') { need(isLead(me), 403, 'Leads and managers only'); const b = await body(); const cur = store.hub();
    const merge = (a, x) => { for (const [k, v] of Object.entries(x || {})) { if (v && typeof v === 'object' && !Array.isArray(v)) a[k] = merge(a[k] || {}, v); else if (!(typeof v === 'string' && v.startsWith('•••'))) a[k] = v; } return a; };
    const next = merge(cur, b.hub);
    if (next.auth?.mode === 'entra' && (!next.auth.tenantId || !next.auth.clientId)) need(false, 400, 'Microsoft sign-in needs the Directory (tenant) ID and Application (client) ID first, and the client secret in OC_AUTH_SECRET. Sign-in mode was not changed, so nobody gets locked out.');
    if (next.auth?.mode === 'entra' && cur.auth?.mode !== 'entra' && !process.env.OC_AUTH_SECRET) need(false, 400, 'Set the client secret in the OC_AUTH_SECRET environment variable on the hub and restart before switching to Microsoft sign-in. Sign-in mode was not changed.');
    store.saveHub(next); store.activity({ person: me.id, action: 'settings', text: 'Changed hub settings' }); return send(res, 200, { hub: hubPublic(store.hub()) }); }
  if (P === '/api/hub/test' && M === 'POST') { need(isLead(me), 403, 'Leads and managers only'); const b = await body();
    if (b.what === 'reminders' || b.what === 'overdue' || b.what === 'summary') { await engine.tick(b.what === 'reminders' ? 'reminder' : b.what); return send(res, 200, { ok: true, summary: 'Scheduler run; see the bell and notify log' }); }
    const r = await notifier.send(b.what === 'email' ? 'taskFailed' : 'taskDone', { title: 'One-Click Migration test alert', text: `Test sent by ${me.name}. If you can read this, ${b.what || 'alerts'} work.`, facts: [['Hub', os.hostname()], ['Time', new Date().toLocaleString()]] }, [me]); return send(res, 200, rec(r)); }
  if (P === '/api/ai/ask' && M === 'POST') { const b = await body(); need(b.question, 400, 'Ask something'); const r = await AI.ask(app, me, b.history || [], String(b.question).slice(0, 4000)); store.activity({ person: me.id, action: 'ai.ask', text: String(b.question).slice(0, 120) }); return send(res, 200, r); }
  if (P === '/api/docs' && M === 'GET') return send(res, 200, docs.list());
  if (P === '/api/docs' && M === 'POST') { need(isLead(me), 403, 'Leads and managers add documents'); const b = await body(); const name = path.basename(String(b.name || '')).replace(/[^\w .()+-]/g, '_'); need(/\.(md|txt|html?|csv|json|ps1|docx|xlsx)$/i.test(name), 400, 'Supported: .md .txt .html .csv .json .ps1 .docx .xlsx'); fs.writeFileSync(path.join(docs.dir, name), Buffer.from(String(b.data || ''), 'base64')); return send(res, 200, { ok: true, name }); }
  if (P === '/api/docs/search' && M === 'GET') return send(res, 200, docs.search(u.searchParams.get('q') || '', 8));
  if (P === '/api/agent/token' && M === 'POST') { for (const t of (me.tokens || []).filter(t => t.kind === 'agent')) auth.revokeToken(me.id, t.id); const raw = auth.newToken(me.id, 'My VM (sub-hub)', 'agent'); store.activity({ person: me.id, action: 'token.create', text: 'Created a "Connect my VM" key (older VM keys revoked)' }); return send(res, 200, { token: raw, hub: store.hub().publicUrl || `${(TLS || req.headers['x-forwarded-proto'] === 'https') ? 'https' : 'http'}://${req.headers.host}` }); }
  if (P === '/api/agent/me' && M === 'GET') return send(res, 200, { status: agents.status(me.id), hasKey: (me.tokens || []).some(t => t.kind === 'agent'), hubPwsh: runner.PWSH?.version || null });
  if (P === '/api/agent/test' && M === 'POST') { need(runner.canRun(me.id), 400, 'No PowerShell available: connect your VM (or install PowerShell 7 on the hub).'); const ss = runner.sess(me.id, 'source'); const lines = [];
    const r = await ss.run(PS.wrap({}, `OC-Log ("Running on " + [Environment]::MachineName + " as " + [Environment]::UserName)
` + PS.env), l => lines.push(l)); const info = r.results.pop() || {};
    return send(res, 200, { where: ss.remote ? 'vm' : 'hub', host: (lines.join(' ').match(/Running on (\S+)/) || [])[1] || '', ps: info.ps, modules: info.modules || {}, lines }); }
  if (P === '/api/agent/package' && M === 'GET') { const files = []; const skip = /^(data|data-live|data-old[^/]*|runtime|\.git|node_modules|\.github)(\/|$)|\.DS_Store$/;
    const walk = d => { for (const n of fs.readdirSync(path.join(ROOT, d))) { const rel = d ? `${d}/${n}` : n; if (skip.test(rel)) continue; const full = path.join(ROOT, rel); if (fs.statSync(full).isDirectory()) walk(rel); else files.push({ name: `one-click-migration-v2/${rel}`, data: fs.readFileSync(full) }); } };
    walk(''); return send(res, 200, require('./lib/xlsx').zip(files), 'application/zip', { 'Content-Disposition': 'attachment; filename="one-click-migration-v2.zip"' }); }
  if (P === '/api/tokens' && M === 'POST') { const b = await body(); const raw = auth.newToken(me.id, b.label); store.activity({ person: me.id, action: 'token.create', text: `Created a Claude/MCP token "${b.label || 'Claude'}"` }); return send(res, 200, { token: raw }); }
  const tk = /^\/api\/tokens\/(\w+)$/.exec(P); if (tk && M === 'DELETE') { auth.revokeToken(me.id, tk[1]); return send(res, 200, { ok: true }); }
  const sc = /^\/api\/scripts\/(\w+)$/.exec(P); if (sc && M === 'GET') { need(PS[sc[1]] && typeof PS[sc[1]] === 'string', 404, 'No such script'); return send(res, 200, { key: sc[1], body: PS[sc[1]].trim() }); }
  if (P === '/api/rules' && M === 'GET') return send(res, 200, RULES.RULES.map(r => ({ id: r.id, stage: r.stage, level: r.level, title: r.title, why: r.why })));
  if (P === '/api/plan' && M === 'GET') return send(res, 200, PHASES.map(p => ({ id: p.id, label: p.label, title: p.title, desc: p.desc, offset: store.hub().phases?.[p.id], tasks: p.tasks.map(t => ({ id: t.id, title: t.title, desc: t.desc, gate: t.gate || null, parallel: !!t.parallel, group: t.group || null, optional: !!t.optional, scripts: t.scripts || [] })) })));

  /* ---------- import: master batch list -> sub-batches (waves) ---------- */
  if (P === '/api/import/master/preview' && M === 'POST') { need(isLead(me), 403, 'Leads and managers import batch lists.'); const b = await body(); const m = BATCH.parseMaster(b); const plan = BATCH.plan(ROOT, m.users, { batchSize: b.batchSize });
    const existing = store.listWaves().filter(w => !w.archived).map(w => `${w.settings.batch}-${w.settings.subBatch}-${w.settings.region}`);
    return send(res, 200, { total: m.users.length, columns: Object.fromEntries(Object.entries(m.columns).filter(([, v]) => v)), plan: plan.map(p => ({ key: p.key, batch: p.batch, sub: p.sub, region: p.region, window: p.window, label: p.label, timeUtc: p.timeUtc, dayOffset: p.dayOffset, users: p.users.length, t0: BATCH.waveT0(b.t0, p), exists: existing.includes(p.key), countries: Object.entries(p.users.reduce((a, u) => { const k = (u.country || '?').toLowerCase(); a[k] = (a[k] || 0) + 1; return a; }, {})).sort((x, y) => y[1] - x[1]).slice(0, 4) })) }); }
  if (P === '/api/import/master/apply' && M === 'POST') { need(isLead(me), 403, 'Leads and managers import batch lists.'); const b = await body(); need(/^\d{4}-\d{2}-\d{2}$/.test(b.t0 || ''), 400, 'Set the programme T-0 date');
    const m = BATCH.parseMaster(b); const plan = BATCH.plan(ROOT, m.users, { batchSize: b.batchSize }); const hub = store.hub(); const made = [];
    for (const p of plan) { if ((b.skip || []).includes(p.key)) continue;
      const demo = !!b.demo, s = { ...JSON.parse(JSON.stringify(hub.defaults)), ...(demo ? DEMO.demoSettings(p.batch, p.sub, p.region) : {}), batch: p.batch, subBatch: p.sub, region: p.region, workers: demo ? 4 : (hub.parallel?.defaultWorkers || 1), teamScripts: {} };
      const w = { id: store.newWaveId(), name: `${p.batch}-${p.sub} ${p.region}`, demo, created: new Date().toISOString(), t0: BATCH.waveT0(b.t0, p), programme: { batch: p.batch, t0: b.t0, source: b.fileName || 'batch list' }, window: p.window ? { label: p.window, timeUtc: p.timeUtc, dayOffset: p.dayOffset, name: p.label } : null,
        owner: b.owner || me.id, assign: b.assign || {}, settings: s, users: p.users.map(u => ({ s: u.s, t: u.t, sSmtp: u.sSmtp, tSmtp: u.tSmtp, region: p.region, name: u.name, tName: u.tName, sId: u.sId, tId: u.tId, country: u.country, window: u.window })), tasks: {}, findings: [], approvals: [], data: {}, reports: {}, evidence: [] };
      store.saveWave(w); store.audit(w, { person: me.id, action: 'wave.create', from: 'batch list', users: w.users.length }); made.push({ id: w.id, name: w.name, users: w.users.length, t0: w.t0 }); }
    store.activity({ person: me.id, action: 'wave.import', text: `Imported ${m.users.length} users from ${b.fileName || 'a batch list'} into ${made.length} sub-batch wave(s)` }); emit({ type: 'waves' }); emit({ type: 'calendar' });
    return send(res, 200, { created: made }); }

  /* ---------- import: programme schedule (Excel / CSV) -> wave dates ---------- */
  if (P === '/api/import/schedule/preview' && M === 'POST') { need(isLead(me), 403, 'Leads and managers import the schedule.'); const b = await body(); return send(res, 200, SCHED.preview(store, b, { dateFormat: b.dateFormat || 'auto', includePast: !!b.includePast })); }
  if (P === '/api/import/schedule/apply' && M === 'POST') { need(isLead(me), 403, 'Leads and managers import the schedule.'); const b = await body(); const pv = SCHED.preview(store, b, { dateFormat: b.dateFormat || 'auto', includePast: !!b.includePast }); const hub = store.hub(); const out = { updated: 0, created: 0, events: 0, skipped: 0 };
    const known = new Set(Object.keys(hub.phases || {}));
    const split = r => { const dates = {}, milestones = {}; for (const [k, v] of Object.entries(r.dates)) (known.has(k) ? dates : milestones)[k] = v; const t0 = dates.t0; delete dates.t0; const teams = {}; for (const [k, code] of Object.entries(r.teams || {})) teams[k] = pv.teams?.[code] ? `${code} (${pv.teams[code]})` : code; return { t0, dates, milestones, teams }; };
    const evs = store.events();
    for (const r of pv.rows) {
      if (r.action === 'skip') { out.skipped++; continue; }
      if (r.action === 'event') { if (!evs.some(e => e.from === 'schedule' && e.date === r.date && e.title === String(r.label).slice(0, 200))) { evs.push({ id: id(4), date: r.date, title: String(r.label).slice(0, 200), notes: r.notes || '', by: me.id, from: 'schedule' }); out.events++; } continue; }
      const { t0, dates, milestones, teams } = split(r); const sched = { status: r.status || '', notes: r.notes || '', source: b.fileName || 'schedule', at: new Date().toISOString() };
      if (r.action === 'update') for (const h of r.waves) { const w = store.wave(h.id); if (t0) { w.t0 = BATCH.waveT0(t0, w.window || {}); w.programme = { ...(w.programme || {}), batch: r.batch, t0 }; } w.phaseDates = { ...(w.phaseDates || {}), ...dates }; w.milestones = { ...(w.milestones || {}), ...milestones }; w.phaseTeams = { ...(w.phaseTeams || {}), ...teams }; w.schedule = sched; store.saveWave(w); store.audit(w, { person: me.id, action: 'schedule.import', t0, phases: dates }); out.updated++; }
      else if (r.action === 'create' && b.create !== false && t0) { const w = { id: store.newWaveId(), name: `${r.batch}${r.sub ? '-' + r.sub : ''}${r.region && !/WINDOW/.test(r.region) ? ' ' + r.region : ''} (planned)`, demo: false, created: new Date().toISOString(), t0, phaseDates: dates, milestones, phaseTeams: teams, schedule: sched, owner: me.id, assign: {}, settings: { ...JSON.parse(JSON.stringify(hub.defaults)), batch: r.batch, subBatch: r.sub || '001', region: /WINDOW/.test(r.region) ? '' : r.region, workers: hub.parallel?.defaultWorkers || 1, teamScripts: {} }, users: [], tasks: {}, findings: [], approvals: [], data: {}, reports: {}, evidence: [], programme: { batch: r.batch, t0, source: b.fileName || 'schedule' } }; store.saveWave(w); out.created++; }
    }
    store.saveEvents(evs);
    store.activity({ person: me.id, action: 'schedule.import', text: `Imported the schedule ${b.fileName || ''}: ${out.updated} wave(s) moved, ${out.created} planned, ${out.events} event(s), ${out.skipped} row(s) skipped` }); emit({ type: 'waves' }); emit({ type: 'calendar' });
    return send(res, 200, out); }

  /* tenant sessions for the signed-in engineer */
  if (P === '/api/sessions' && M === 'GET') return send(res, 200, runner.info(me.id));
  if (P === '/api/sessions/signout' && M === 'POST') { runner.stopAll(me.id); return send(res, 200, { ok: true }); }
  if (P === '/api/sessions/signin' && M === 'POST') {
    const b = await body(), side = b.side === 'target' ? 'target' : 'source', w = store.wave(b.wave); need(w, 404, 'Open a wave first');
    if (w.demo) { w.data._demoSign = { ...(w.data._demoSign || {}), [side]: true }; store.saveWave(w); return send(res, 200, { ok: true, account: DEMO.simulate(side, 'signIn', {}, w).account, demo: true }); }
    const s = w.settings[side], ss = runner.sess(me.id, side);
    const r = await ss.run(PS.wrap({ scopes: ['User.Read', 'User.Read.All', 'Organization.Read.All', 'RoleEligibilitySchedule.Read.Directory', 'RoleAssignmentSchedule.ReadWrite.Directory'], tenant: s.tenant || s.tenantId || '', device: (w.settings.signIn || 'browser') === 'device' }, PS.signIn), line => store.log(w, 'signin', `${side}: ${line}`));
    const info = r.results.pop() || {}; const wantT = lc(s.tenantId), wantD = lc(s.tenant);
    if ((wantT && lc(info.tenantId) !== wantT) || (wantD && !(info.domains || []).map(lc).includes(wantD))) { ss.stop(); throw new HttpError(400, `Signed in to the wrong tenant (${info.tenantName || info.tenantId}). Expected ${s.tenant || s.tenantId}.`); }
    ss.account = info.account; ss.tenantId = info.tenantId; ss.connected.graph = true; if (!s.tenantId) { s.tenantId = info.tenantId; store.saveWave(w); }
    store.audit(w, { person: me.id, action: 'tenant.signin', side, account: info.account }); store.activity({ person: me.id, action: 'tenant.signin', wave: w.id, waveName: w.name, text: `Signed in to ${side} as ${info.account}` }); runner.changed(me.id);
    return send(res, 200, { ok: true, account: info.account });
  }

  /* ---------------- one wave ---------------- */
  const m = /^\/api\/waves\/([\w-]+)(\/.*)?$/.exec(P); if (!m) throw new HttpError(404, 'Unknown route');
  const w = store.wave(m[1]); need(w, 404, 'Wave not found');
  const sub = m[2] || '', changed = () => { store.saveWave(w); emit({ type: 'wave', wave: w.id }); };
  if (!sub && M === 'GET') return send(res, 200, { ...engine.publicWave(w), sessions: w.demo ? { source: { account: w.data._demoSign?.source || w.data._demoConnected ? 'engineer.admin@contoso.onmicrosoft.com (demo)' : null }, target: { account: w.data._demoSign?.target || w.data._demoConnected ? 'engineer.admin@fabrikam.onmicrosoft.com (demo)' : null } } : runner.info(me.id), canApprove: engine.canApprove(me), canEdit: canEditWave(me, w) });
  if (!sub && M === 'PUT') { need(canEditWave(me, w), 403, 'Only the wave owner, its assignees, a lead or a manager can change it.'); const b = await body();
    if (b.name) w.name = String(b.name).slice(0, 120); if (b.t0) { need(/^\d{4}-\d{2}-\d{2}$/.test(b.t0), 400, 'T-0 must be YYYY-MM-DD'); w.t0 = b.t0; }
    if (b.owner && isLead(me)) w.owner = b.owner; if (b.assign && isLead(me)) w.assign = { ...(w.assign || {}), ...b.assign };
    if (b.settings) { const s = w.settings; for (const [k, v] of Object.entries(b.settings)) { if (v && typeof v === 'object' && !Array.isArray(v)) s[k] = { ...(s[k] || {}), ...v }; else s[k] = v; } }
    if ('archived' in b && isLead(me)) w.archived = !!b.archived;
    store.audit(w, { person: me.id, action: 'wave.update', fields: Object.keys(b) }); changed(); emit({ type: 'calendar' }); return send(res, 200, engine.publicWave(w)); }
  if (!sub && M === 'DELETE') { need(isLead(me), 403, 'Leads and managers only'); need(!engine.isRunning(w), 409, 'Stop the running phase first'); store.deleteWave(w.id); emit({ type: 'waves' }); return send(res, 200, { ok: true }); }
  if (sub === '/users' && M === 'POST') { need(canEditWave(me, w), 403, 'Not your wave'); need(!engine.isRunning(w), 409, 'A phase is running'); const b = await body(); const users = BATCH.parseMaster(b.xlsx ? b : { csv: b.csv }).users.map(u => ({ ...u, region: u.region || w.settings.region })); need(users.length, 400, 'No user rows found'); w.users = users; w.findings = []; w.tasks = {}; w.data = {}; w.reports = {}; w.evidence = []; store.audit(w, { person: me.id, action: 'users.import', count: users.length }); store.activity({ person: me.id, action: 'users.import', wave: w.id, waveName: w.name, text: `Imported ${users.length} users into ${w.name}` }); changed(); return send(res, 200, engine.publicWave(w)); }
  /* PIM: read-only refresh or activation, outside any task. Never required for steps to run. */
  if (sub === '/pim' && M === 'GET') return send(res, 200, PIM.view(w));
  if (sub === '/pim' && M === 'POST') {
    const b = await body(), side = b.side === 'target' ? 'target' : 'source', act = b.action === 'activate' ? 'activate' : 'refresh', who = me.email || me.name;
    const roles = (Array.isArray(b.roles) && b.roles.length ? b.roles : (w.settings.pim?.[side] || [])).filter(Boolean).map(String);
    if (w.demo) { PIM.record(w, side, act === 'activate' ? DEMO.simulate(side, 'pim', { roles, hours: w.settings.pim?.hours || 8 }, w).roles : roles.map(r => PIM.isActive((w.data.pim?.[side] || {})[r]) ? { role: r, state: 'active', start: w.data.pim[side][r].activatedAt, until: w.data.pim[side][r].until } : { role: r, state: 'eligible' }), who); changed(); return send(res, 200, PIM.view(w)); }
    const ss = runner.sess(me.id, side); need(ss.connected.graph, 400, `Sign in to the ${side} tenant first (Sessions bar at the top of the wave). PIM uses that Microsoft sign-in.`);
    need(act === 'refresh' || roles.length, 400, `No PIM roles listed for the ${side} tenant (wave Settings > PIM roles).`);
    const hours = Math.max(1, Math.min(24, Number(b.hours || w.settings.pim?.hours || 8)));
    const r = await ss.run(PS.wrap(act === 'activate' ? { roles, hours, justification: w.settings.pim?.justification || `Cross-tenant migration ${engine.names(w).batch}`, ticket: w.settings.pim?.ticket || '' } : {}, act === 'activate' ? PS.pim : PS.pimStatus), line => store.log(w, 'pim', `${side}: ${line}`));
    PIM.record(w, side, (r.results.pop() || {}).roles || [], who);
    store.audit(w, { person: me.id, action: 'pim.' + act, side, roles: act === 'activate' ? roles : undefined });
    if (act === 'activate') store.activity({ person: me.id, action: 'pim.activate', wave: w.id, waveName: w.name, text: `PIM activation in ${side}: ${roles.join(', ')}` });
    changed(); return send(res, 200, PIM.view(w)); }
  if (sub === '/removelist' && M === 'POST') { const b = await body(); const text = String(b.list || ''); const list = /,|\n/.test(text) && /userprincipalname|emailaddress/i.test(text.split('\n')[0]) ? csvObjects(text).rows.map(r => Object.values(r).find(v => /@/.test(v))).filter(Boolean) : text.split(/[\s,;]+/).filter(x => x.includes('@')); w.data.removeList = [...new Set(list.map(lc))]; store.audit(w, { person: me.id, action: 'removelist.set', count: w.data.removeList.length }); changed(); return send(res, 200, { ok: true, count: w.data.removeList.length }); }
  const ph = /^\/phases\/(\w+)\/(run|stop)$/.exec(sub);
  if (ph && M === 'POST') { need(PHASES.some(p => p.id === ph[1]), 404, 'No such phase');
    if (ph[2] === 'stop') { engine.stop(w, ph[1]); store.activity({ person: me.id, action: 'phase.stop', wave: w.id, waveName: w.name, text: `Stopped ${ph[1]}` }); return send(res, 200, { ok: true }); }
    need(w.users.length, 400, 'Import the user map first (Users tab).'); need(!engine.isRunning(w, ph[1]), 409, 'Already running');
    engine.runPhase(w, ph[1], me).catch(e => store.log(w, 'app', 'Engine error: ' + e.stack)); return send(res, 200, { ok: true }); }
  const ta = /^\/tasks\/([\w.]+)\/(approve|retry|skip|reset|continue)$/.exec(sub);
  if (ta && M === 'POST') { await engine.act(w, ta[1], ta[2], me, await body()); return send(res, 200, { ok: true }); }
  const rp = /^\/reports\/([\w.]+)(\/download|\/upload|\/send)?$/.exec(sub);
  if (rp) { const r = store.report(w, rp[1]); need(r, 404, 'No such report yet');
    if (!rp[2] && M === 'GET') return send(res, 200, r);
    if (rp[2] === '/download' && M === 'GET') {
      const fmt = u.searchParams.get('fmt') || 'csv', split = u.searchParams.get('split'), value = u.searchParams.get('value');
      const rows = split ? r.rows.filter(x => String(x[split]) === value) : r.rows;
      const name = engine.reportFileName(w, r, split ? { split: true, value } : {});
      store.activity({ person: me.id, action: 'report.download', wave: w.id, waveName: w.name, text: `Downloaded ${name}` });
      if (fmt === 'xlsx') return download(res, name.replace(/\.csv(_.*)?$/i, (a, s) => `${s || ''}.xlsx`), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', writeXlsx([{ name: r.title, columns: r.columns, rows }]));
      return download(res, name, 'text/csv; charset=utf-8', toCsv(rows, r.columns));
    }
    if (rp[2] === '/upload' && M === 'POST') { need(canEditWave(me, w), 403, 'Not your wave'); const b = await body(); const o = csvObjects(b.csv); need(o.rows.length, 400, 'The file has no rows');
      const missing = r.columns.filter(c => !o.columns.includes(c)); need(!missing.length || b.force, 400, `Headers differ from ${r.fileName}. Missing: ${missing.join(', ')}. Upload the same layout (or tick "keep my columns").`);
      const prev = r.rows.length; Object.assign(r, { rows: o.rows, columns: b.force ? o.columns : r.columns, source: 'upload', uploadedBy: me.id, uploadedAt: new Date().toISOString() }); store.saveReport(w, r); store.audit(w, { person: me.id, action: 'report.upload', key: r.key, rows: o.rows.length, prev }); store.activity({ person: me.id, action: 'report.upload', wave: w.id, waveName: w.name, text: `Uploaded a corrected ${r.fileName} (${o.rows.length} rows)` }); changed(); return send(res, 200, { ok: true, rows: o.rows.length }); }
    if (rp[2] === '/send' && M === 'POST') { const b = await body(); const people = engine.audience(w, r.phase, 'hierarchy', me); const rec = await notifier.send('reportReady', { title: `${r.title}: ${w.name}`, text: b.text || r.summary || `${r.rows.length} rows`, wave: w.id, url: engine.hubUrl() ? `${engine.hubUrl()}/#/wave/${w.id}/reports/${r.key}` : '' }, people, [{ name: r.fileName, type: 'text/csv', data: toCsv(r.rows, r.columns) }]); return send(res, 200, rec); }
  }
  if (sub === '/reports-all.xlsx' && M === 'GET') { const reps = Object.keys(w.reports || {}).map(k => store.report(w, k)).filter(Boolean); return download(res, `${w.name.replace(/[^\w-]+/g, '_')}-reports.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', writeXlsx(reps.map(r => ({ name: r.key, columns: r.columns, rows: r.rows })))); }
  if (sub === '/logs' && M === 'GET') return send(res, 200, { text: store.readLog(w, u.searchParams.get('task') || 'app') });
  if (sub === '/audit' && M === 'GET') return send(res, 200, store.auditList(w).map(a => ({ ...a, name: store.person(a.person)?.name })));
  const ev = /^\/evidence\/([\w.]+)$/.exec(sub);
  if (ev && M === 'POST') { const b = await body(); const mm = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(String(b.dataUrl || '')); need(mm, 400, 'Paste or drop a PNG, JPEG or WebP image'); const file = `${ev[1]}-${Date.now()}.${mm[1] === 'jpeg' ? 'jpg' : mm[1]}`; fs.writeFileSync(path.join(store.evidenceDir(w), file), Buffer.from(mm[2], 'base64'));
    let e = (w.evidence || []).find(x => x.task === ev[1]); if (!e) { const t = taskById(ev[1]); e = { task: ev[1], phase: t?.phase, title: t?.title, at: new Date().toISOString(), by: me.id, byName: me.name, state: w.tasks[ev[1]]?.state || 'idle', summary: w.tasks[ev[1]]?.summary || '', scripts: t?.scripts || [], log: [], shots: [] }; w.evidence = [...(w.evidence || []), e]; }
    e.shots = [...(e.shots || []), { file, name: String(b.name || 'Screenshot').slice(0, 80), by: me.id, byName: me.name, at: new Date().toISOString() }]; store.audit(w, { person: me.id, action: 'evidence.add', task: ev[1], file }); changed(); return send(res, 200, { ok: true, file }); }
  const ef = /^\/evidence\/file\/([\w.-]+)$/.exec(sub);
  if (ef && M === 'GET') { const f = path.join(store.evidenceDir(w), ef[1]); need(fs.existsSync(f), 404, 'No such file'); return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream'); }
  if (sub === '/runbook.xlsx' && M === 'GET') return download(res, `Runbook-evidence-${w.name.replace(/[^\w-]+/g, '_')}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', RUNBOOK.workbook(w, store));
  if (sub === '/runbook.html' && M === 'GET') { const html = RUNBOOK.htmlPack(w, store).replace(/src="evidence\//g, `src="/api/waves/${w.id}/evidence/file/`); return send(res, 200, html, 'text/html; charset=utf-8'); }
  if (sub === '/runbook/fill' && M === 'POST') { RUNBOOK.fillTemplate(ROOT); }
  throw new HttpError(404, 'Unknown route');
}
const rec = r => ({ ok: true, summary: r.summary, results: r.results });

const handler = async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`), P = u.pathname, M = req.method;
  try {
    /* static */
    if (!P.startsWith('/api/') && !P.startsWith('/auth/') && P !== '/mcp') {
      const f = path.join(PUB, P === '/' ? 'index.html' : path.normalize(P).replace(/^([/\\])+/, ''));
      if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
      return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
    }
    const secure = !!TLS || req.headers['x-forwarded-proto'] === 'https';
    /* sign-in */
    if (P === '/auth/login') { const base = store.hub().auth.redirectUri || `${secure ? 'https' : 'http'}://${req.headers.host}/auth/callback`; res.writeHead(302, { Location: auth.loginUrl(base) }); return res.end(); }
    if (P === '/auth/callback') { try { const p = await auth.callback(Object.fromEntries(u.searchParams)); auth.setCookie(res, auth.createSession(p, { ip: req.socket.remoteAddress, ua: req.headers['user-agent'] }), secure); store.activity({ person: p.id, action: 'signin', text: 'Signed in with Microsoft', ip: req.socket.remoteAddress }); notifier.send('signIn', { title: `${p.name} signed in`, text: new Date().toLocaleString() }, store.chain(p.id)).catch(() => { }); res.writeHead(302, { Location: '/#/today' }); return res.end(); }
      catch (e) {
        if (e.code === 'STATE' && auth.fromRequest(req)?.via === 'cookie') { res.writeHead(302, { Location: '/#/today' }); return res.end(); }   /* second load of an already-finished sign-in */
        console.log(`  ! Microsoft sign-in failed: ${e.message}`); store.activity({ person: 'system', action: 'signin.failed', text: `Microsoft sign-in failed: ${String(e.message).slice(0, 300)}` });
        return send(res, 400, `<div style="font-family:sans-serif;max-width:640px;margin:60px auto;line-height:1.5"><h2>Sign-in failed</h2><p>${String(e.message).replace(/</g, '&lt;')}</p><p><a href="/auth/login">Sign in with Microsoft again</a> · <a href="/">Back to the hub</a></p><p style="color:#667;font-size:13px">Open the hub at the same address every time (http://localhost:4370 on a Mac). If it keeps failing, start the hub with <code>./start.sh live pick</code> to get the person picker back.</p></div>`, 'text/html; charset=utf-8'); } }
    if (P === '/api/auth/demo' && M === 'POST') { need(store.hub().auth.mode === 'demo', 403, 'Demo sign-in is off'); const b = await readBody(req); const p = store.person(b.pid); need(p, 404, 'No such person'); auth.setCookie(res, auth.createSession(p), secure); store.activity({ person: p.id, action: 'signin', text: 'Signed in (demo)' }); return send(res, 200, { ok: true }); }
    if (P === '/api/auth/logout' && M === 'POST') { const s = auth.fromRequest(req); auth.end(req); auth.clearCookie(res); if (s) { store.activity({ person: s.person.id, action: 'signout', text: 'Signed out' }); runner.stopAll(s.person.id); } return send(res, 200, { ok: true }); }
    if (P === '/api/me') { const s = auth.fromRequest(req); const h = store.hub(); if (!s) return send(res, 401, { mode: h.auth.mode, live: LIVE, org: h.orgName, demoPeople: h.auth.mode === 'demo' ? store.people().map(pub) : undefined }); return send(res, 200, { me: pub(s.person), chain: store.chain(s.person.id).map(pub), org: h.orgName, mode: h.auth.mode, live: LIVE, publicUrl: h.publicUrl || `${secure ? 'https' : 'http'}://${req.headers.host}`, ai: !!process.env[h.ai?.keyEnv || 'ANTHROPIC_API_KEY'] }); }

    /* MCP (Claude) */
    if (P === '/mcp') {
      if (M === 'GET' || M === 'DELETE') return send(res, 405, { error: 'Use POST' }, 'application/json', { Allow: 'POST' });
      const qt = u.searchParams.get('token'); const s = auth.fromRequest(qt && !req.headers.authorization ? { headers: { authorization: `Bearer ${qt}` } } : req); if (!s || s.via !== 'token') return send(res, 401, { error: 'Send a personal token: Authorization: Bearer ocp_...' }, 'application/json', { 'WWW-Authenticate': 'Bearer' });
      const out = await MCP.http(await readBody(req), s.person, app.tools);
      if (!out) { res.writeHead(202, SEC); return res.end(); }
      return send(res, 200, out);
    }
    /* calendar feed for Outlook (token in the query string, read-only) */
    if (P === '/api/calendar.ics') { const fake = { headers: { authorization: `Bearer ${u.searchParams.get('token') || ''}`, cookie: req.headers.cookie } }; const s = auth.fromRequest(fake); need(s, 401, 'Token needed'); const mine = u.searchParams.get('mine') === '1'; const ev = CAL.allEvents(store, { from: addDays(ymdLocal(), -30), to: addDays(ymdLocal(), 120), people: mine ? [s.person.id] : null }); return send(res, 200, CAL.ics(ev, engine.hubUrl(), `${store.hub().orgName} migration plan`), 'text/calendar; charset=utf-8'); }

    const s = auth.fromRequest(req); if (!s) return send(res, 401, { error: 'Sign in first' });
    if (M !== 'GET' && s.via === 'cookie' && req.headers['x-oc'] !== '1') return send(res, 403, { error: 'Missing app header' });
    if (s.via === 'token') {
      need(P.startsWith('/api/agent/') && s.kind === 'agent', 403, 'This token only works for Claude (MCP). Agents need a "Connect my VM" token.');
      if (P === '/api/agent/poll' && M === 'GET') { res.writeHead(200, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return agents.poll(s.person.id, { host: String(u.searchParams.get('host') || '').slice(0, 80), user: String(u.searchParams.get('user') || '').slice(0, 120), version: String(u.searchParams.get('v') || '').slice(0, 20), pwsh: String(u.searchParams.get('pwsh') || '').slice(0, 20) }, res); }
      if (P === '/api/agent/events' && M === 'POST') { const b = (await readBody(req, 8e6)) || {}; agents.events(s.person.id, b.events); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'Unknown agent call' });
    }
    if (P === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      const c = { res, pid: s.person.id }; clients.add(c); res.write(`data: ${JSON.stringify({ type: 'hello', sessions: runner.info(s.person.id) })}\n\n`);
      const ka = setInterval(() => res.write(': ka\n\n'), 20000); req.on('close', () => { clearInterval(ka); clients.delete(c); }); return;
    }
    return await route(req, res, u, P, s.person);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.code && e.code < 600 ? e.code : 400, { error: e.message });
  }
};

const server = TLS ? https.createServer(TLS, handler) : http.createServer(handler);
let port = PORT, tries = 0;
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && !process.env.OC_PORT_STRICT && tries < 10) { console.log(`  Port ${port} is busy (another copy, or v1, is running). Trying ${port + 1}...`); tries++; port++; return setTimeout(() => server.listen(port, HOST), 200); }
  console.error(`\n  Could not start: ${e.code === 'EADDRINUSE' ? `port ${port} is in use. Stop the other app (macOS: lsof -ti :${port} | xargs kill) or set OC_PORT.` : e.message}\n`); process.exit(1);
});
server.listen(port, HOST, async () => {
  await seedDemo().catch(e => console.error('Demo seed failed:', e));
  const hub = store.hub(), url = `${TLS ? 'https' : 'http'}://${HOST === '0.0.0.0' ? os.hostname() : HOST}:${port}/`;
  console.log('\n  +------------------------------------------------------------------');
  console.log('  |  One-Click Migration v2 (hub)');
  { let v = ''; try { v = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { } if (v) console.log(`  |  Version: ${v}`); }
  console.log(`  |  Sign-in: ${hub.auth.mode === 'entra' ? 'Microsoft Entra ID' : 'DEMO (pick a person)'}    PowerShell 7: ${runner.PWSH ? runner.PWSH.version : 'not found (demo waves only)'}`);
  console.log(`  |  Open: ${url}`);
  console.log(`  |  Data: ${store.dir}    Docs: ${docs.dir}`);
  console.log(`  |  ${HOST === '127.0.0.1' ? 'Local only. Set OC_HOST=0.0.0.0 (with OC_TLS_PFX) to serve the team.' : 'Serving the network.'}  Ctrl+C stops it.`);
  console.log('  +------------------------------------------------------------------\n');
  if (!process.env.OC_NO_OPEN) { try { const o = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]]; spawn(o[0], o[1], { detached: true, stdio: 'ignore' }).on('error', () => { }).unref(); } catch { } }
});
process.on('SIGINT', () => { runner.stopAll(); setTimeout(() => process.exit(0), 400); });
process.on('unhandledRejection', e => console.error('unhandled', e));
