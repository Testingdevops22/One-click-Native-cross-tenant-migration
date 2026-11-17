'use strict';
/* File store. Everything lives under the data folder (OC_DATA, default ./data):
     hub.json            hub settings (notifications, reminders, AI, tenants defaults). Secrets come from env vars.
     people.json         team tree: manager -> leads -> engineers (parent links)
     events.json         custom calendar events (phase events are derived from each wave's T-0)
     activity.jsonl      sign-ins, sign-outs, heartbeats rolled up, every action (for the manager's live view)
     notify.jsonl        every notification sent (email / Teams), with result
     waves/<id>/wave.json, audit.jsonl, logs/<task>.log, reports/<key>.json, evidence/<file>
   Writes are atomic (tmp + rename). Reads are cached in memory. */
const fs = require('fs'), path = require('path');
const { id, ymdLocal } = require('./util');

class Store {
  constructor(dir) {
    this.dir = path.resolve(dir); this.waves = path.join(this.dir, 'waves');
    fs.mkdirSync(this.waves, { recursive: true });
    this.cache = new Map(); this.waveCache = new Map();
  }
  f(n) { return path.join(this.dir, n); }
  readJson(n, fallback) { if (this.cache.has(n)) return this.cache.get(n); const p = this.f(n); let v = fallback; try { if (fs.existsSync(p)) v = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { } this.cache.set(n, v); return v; }
  writeJson(n, v) { const p = this.f(n); fs.writeFileSync(p + '.tmp', JSON.stringify(v, null, 1)); fs.renameSync(p + '.tmp', p); this.cache.set(n, v); }
  append(n, obj) { fs.appendFileSync(this.f(n), JSON.stringify(obj) + '\n'); }
  tail(n, max = 500, filter) { const p = this.f(n); if (!fs.existsSync(p)) return []; const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean); const out = []; for (let i = lines.length - 1; i >= 0 && out.length < max; i--) { try { const o = JSON.parse(lines[i]); if (!filter || filter(o)) out.push(o); } catch { } } return out; }

  /* ---- hub settings ---- */
  hub() { return this.readJson('hub.json', null) || this.defaultHub(); }
  saveHub(h) { this.writeJson('hub.json', h); }
  defaultHub() {
    return {
      orgName: 'Migration Factory',
      publicUrl: '',                           // e.g. https://jumpbox01.corp.local:4370 (used in alert links and the calendar feed)
      auth: { mode: 'demo', tenantId: '', clientId: '', redirectUri: '', roleClaim: true },
      notify: {
        email: { enabled: false, tenantId: '', clientId: '', sender: '', secretEnv: 'OC_MAIL_SECRET' },
        teams: { enabled: false, webhooks: { team: '', managers: '' } },
        events: { taskDone: ['teams'], taskFailed: ['teams', 'email'], approvalNeeded: ['teams', 'email'], reportReady: ['teams'], dailyReminder: ['teams', 'email'], overdue: ['teams', 'email'], signIn: [], dailySummary: ['email'] }
      },
      schedule: { reminderTime: '09:00', overdueTime: '17:00', summaryTime: '19:00', idleMinutes: 15, workdaysOnly: false },
      phases: { t14: -14, t10: -10, t4: -4, t3: -3, t0: 0 },
      approvals: { roles: ['lead', 'manager'] },
      parallel: { defaultWorkers: 1, maxWorkers: 8, appAuth: { appId: '', certThumbprint: '', sourceOrg: '', targetOrg: '' } },
      ai: { provider: 'anthropic', model: 'claude-sonnet-5-5', keyEnv: 'ANTHROPIC_API_KEY' },
      defaults: {
        tooling: '1st', batchMax: 250, pollSeconds: 60, signIn: 'browser',
        source: { tenant: '', tenantId: '', spoAdminUrl: '', myHostUrl: '', eligibleGroup: '' },
        target: { tenant: '', tenantId: '', spoAdminUrl: '', myHostUrl: '', migrationEndpoint: '', deliveryDomain: '' },
        pim: { source: ['Exchange Recipient Administrator', 'SharePoint Administrator', 'Global Reader'], target: ['Exchange Recipient Administrator', 'SharePoint Administrator', 'Microsoft 365 Migration Administrator', 'Groups Administrator', 'Intune Administrator'], hours: 8 },
        teamScriptsDir: ''
      }
    };
  }

  /* ---- people / team tree ---- */
  people() { return this.readJson('people.json', []); }
  savePeople(p) { this.writeJson('people.json', p); }
  person(pid) { return this.people().find(p => p.id === pid) || null; }
  upsertPerson(p) { const all = this.people(); const i = all.findIndex(x => x.id === p.id || (p.email && x.email && x.email.toLowerCase() === p.email.toLowerCase())); if (i >= 0) all[i] = { ...all[i], ...p, id: all[i].id }; else all.push({ role: 'engineer', parent: null, ...p }); this.savePeople(all); return all[i >= 0 ? i : all.length - 1]; }
  /* everyone under a node (inclusive) */
  subtree(pid) { const all = this.people(), out = new Set([pid]); let grew = true; while (grew) { grew = false; for (const p of all) if (p.parent && out.has(p.parent) && !out.has(p.id)) { out.add(p.id); grew = true; } } return [...out]; }
  chain(pid) { const out = []; let p = this.person(pid), guard = 0; while (p?.parent && guard++ < 10) { p = this.person(p.parent); if (p) out.push(p); } return out; }

  /* ---- calendar custom events ---- */
  events() { return this.readJson('events.json', []); }
  saveEvents(e) { this.writeJson('events.json', e); }

  /* ---- activity ---- */
  activity(rec) { const r = { at: new Date().toISOString(), ...rec }; this.append('activity.jsonl', r); return r; }
  activityFor(pids, max = 300) { const s = pids ? new Set(pids) : null; return this.tail('activity.jsonl', max, a => !s || s.has(a.person)); }

  /* ---- waves ---- */
  wdir(wid) { return path.join(this.waves, String(wid).replace(/[^\w-]/g, '')); }
  wave(wid) { if (this.waveCache.has(wid)) return this.waveCache.get(wid); const f = path.join(this.wdir(wid), 'wave.json'); if (!fs.existsSync(f)) return null; const w = JSON.parse(fs.readFileSync(f, 'utf8')); this.waveCache.set(wid, w); return w; }
  saveWave(w) { w.updated = new Date().toISOString(); const d = this.wdir(w.id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'wave.json.tmp'), JSON.stringify(w)); fs.renameSync(path.join(d, 'wave.json.tmp'), path.join(d, 'wave.json')); this.waveCache.set(w.id, w); }
  listWaves() { return fs.readdirSync(this.waves).map(d => this.wave(d)).filter(Boolean); }
  newWaveId() { return ymdLocal().replace(/-/g, '') + '-' + id(3); }
  deleteWave(wid) { const d = this.wdir(wid); const trash = path.join(this.dir, 'deleted'); fs.mkdirSync(trash, { recursive: true }); fs.renameSync(d, path.join(trash, path.basename(d) + '-' + Date.now())); this.waveCache.delete(wid); }
  audit(w, rec) { const d = this.wdir(w.id); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, 'audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n'); }
  auditList(w, max = 500) { const f = path.join(this.wdir(w.id), 'audit.jsonl'); if (!fs.existsSync(f)) return []; return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).slice(-max).reverse().map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  log(w, task, text) { const d = path.join(this.wdir(w.id), 'logs'); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, `${task || 'app'}.log`), `${new Date().toISOString()}  ${text}\n`); }
  readLog(w, task, lines = 600) { const f = path.join(this.wdir(w.id), 'logs', `${String(task).replace(/[^\w.-]/g, '')}.log`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').slice(-lines).join('\n') : ''; }

  /* ---- reports: stored as data (rows + columns), downloaded on demand as CSV / XLSX ---- */
  saveReport(w, rep) { const d = path.join(this.wdir(w.id), 'reports'); fs.mkdirSync(d, { recursive: true }); rep.updated = new Date().toISOString(); fs.writeFileSync(path.join(d, `${rep.key}.json`), JSON.stringify(rep)); w.reports = w.reports || {}; w.reports[rep.key] = { key: rep.key, title: rep.title, fileName: rep.fileName, phase: rep.phase, task: rep.task, rows: rep.rows.length, updated: rep.updated, by: rep.by || null, summary: rep.summary || '', source: rep.source || 'run', category: rep.category || 'report' }; return rep; }
  report(w, key) { const f = path.join(this.wdir(w.id), 'reports', `${String(key).replace(/[^\w.-]/g, '')}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; }

  /* ---- evidence (runbook screenshots) ---- */
  evidenceDir(w) { const d = path.join(this.wdir(w.id), 'evidence'); fs.mkdirSync(d, { recursive: true }); return d; }
}

module.exports = { Store };
