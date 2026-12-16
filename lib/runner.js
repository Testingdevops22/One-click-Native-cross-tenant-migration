'use strict';
/* PowerShell execution for the hub.
   One long-lived pwsh process (scripts/host.ps1) per engineer per tenant side: "<personId>|source", "<personId>|target-spo", ...
   Parallel workers are extra processes "<personId>|target|w2" ... signed in app-only with a certificate (hub Settings -> Parallel).
   If no certificate is configured, the runner quietly uses one worker: parallel is never mandatory.
   Sign-in for remote engineers uses the device code flow: the code is pushed to that engineer's browser. */
const { spawn, spawnSync } = require('child_process');
const path = require('path'), crypto = require('crypto');
const PS = require('./ps');
const { chunk, sleep } = require('./util');

const IS_WIN = process.platform === 'win32';
function findBin(cands) {
  for (const c of cands) { try { const r = spawnSync(c, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8', timeout: 15000, windowsHide: true }); if (r.status === 0 && r.stdout.trim()) return { bin: c, version: r.stdout.trim() }; } catch { } }
  return null;
}

class Session {
  constructor(key, runner) { this.key = key; this.runner = runner; this.proc = null; this.queue = Promise.resolve(); this.jobs = new Map(); this.account = null; this.tenantId = null; this.connected = {}; this.buf = ''; this.lastUsed = Date.now(); }
  get side() { return this.key.split('|')[1]; }
  get pid() { return this.key.split('|')[0]; }
  get spo() { return /-spo$/.test(this.side); }
  start() {
    if (this.proc) return this.ready;
    const sh = this.spo && this.runner.WINPS ? this.runner.WINPS : this.runner.PWSH;
    if (!sh) throw new Error('PowerShell 7 (pwsh) was not found on the hub. Run start.ps1 -Modules, then restart. (Demo waves work without it.)');
    this.shell = sh;
    this.proc = spawn(sh.bin, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.runner.root, 'scripts', 'host.ps1')], { cwd: this.runner.dataDir, windowsHide: true, env: { ...process.env, OC_SESSION: this.key } });
    this.ready = new Promise((res, rej) => { this._ready = res; setTimeout(() => rej(new Error(`${this.key} session did not start`)), 60000); });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', d => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const line = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1); this.onLine(line); } });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', d => { for (const j of this.jobs.values()) j.onLine?.('stderr: ' + d.trim()); });
    this.proc.on('exit', code => { const e = new Error(`${this.key} PowerShell session ended (code ${code})`); for (const j of this.jobs.values()) j.reject(e); this.jobs.clear(); this.proc = null; this.connected = {}; this.account = null; this.runner.exited?.(this.key); this.runner.changed(this.pid); });
    return this.ready;
  }
  onLine(line) {
    const m = /^@@OC@@(READY|OUT|RES|END)@@([^@]*)@@(.*)$/.exec(line);
    if (!m) { for (const j of this.jobs.values()) j.onLine?.(line); return; }
    const [, tag, jid, rest] = m;
    if (tag === 'READY') { this.version = rest; return this._ready(); }
    const j = this.jobs.get(jid); if (!j) return;
    if (tag === 'OUT') {
      j.lines.push(rest); j.onLine?.(rest);
      const dc = /enter the code\s+([A-Z0-9-]{6,})/i.exec(rest);
      if (dc) this.runner.emit({ type: 'devicecode', person: this.pid, session: this.side, code: dc[1], url: (/(https:\/\/[^\s]+?)(?=[\s.,]*(?:\s|$))/i.exec(rest) || [])[1] || 'https://microsoft.com/devicelogin' });
    } else if (tag === 'RES') { try { j.results.push(JSON.parse(rest)); } catch { j.lines.push(rest); } }
    else if (tag === 'END') { this.jobs.delete(jid); const [st, ...msg] = rest.split('@@'); if (st === 'ok') j.resolve({ results: j.results, lines: j.lines }); else { const e = new Error(msg.join('@@') || 'PowerShell error'); e.lines = j.lines; j.reject(e); } }
  }
  run(script, onLine) {
    this.lastUsed = Date.now();
    const job = () => new Promise(async (resolve, reject) => {
      try { await this.start(); } catch (e) { return reject(e); }
      const jid = crypto.randomBytes(6).toString('hex');
      this.jobs.set(jid, { resolve, reject, onLine, lines: [], results: [] });
      this.proc.stdin.write(JSON.stringify({ id: jid, b64: Buffer.from(script, 'utf8').toString('base64') }) + '\n');
    });
    const p = this.queue.then(job, job); this.queue = p.catch(() => { }); return p;
  }
  stop() { if (this.proc) { try { this.proc.stdin.write('__EXIT__\n'); } catch { } const pr = this.proc; setTimeout(() => { try { pr.kill(); } catch { } }, 3000); } }
}

/* Same interface as Session, but the PowerShell runs on the engineer's own VM through the sub-hub agent (lib/agentlink.js).
   Sign-in state (account, connected) is kept here on the hub, exactly as for a local session. */
class RemoteSession {
  constructor(key, runner) { this.key = key; this.runner = runner; this.queue = Promise.resolve(); this.account = null; this.tenantId = null; this.connected = {}; this.lastUsed = Date.now(); this.remote = true; }
  get side() { return this.key.split('|')[1]; }
  get pid() { return this.key.split('|')[0]; }
  get spo() { return /-spo$/.test(this.side); }
  get proc() { return this.runner.agents.online(this.pid) ? true : null; }
  get shell() { const st = this.runner.agents.status(this.pid); return { version: `${st.pwsh || 'pwsh'} on ${st.host || 'your VM'}` }; }
  start() { return Promise.resolve(); }
  run(script, onLine) {
    this.lastUsed = Date.now();
    const job = () => this.runner.agents.run(this.pid, this.key, script, onLine);
    const p = this.queue.then(job, job); this.queue = p.catch(() => { }); return p;
  }
  reset() { this.account = null; this.tenantId = null; this.connected = {}; }
  stop() { this.runner.agents.stop(this.pid, this.key); this.reset(); this.runner.changed(this.pid); }
}

class Runner {
  constructor({ root, dataDir, emit, hub }) {
    this.root = require('path').resolve(root); this.dataDir = require('path').resolve(dataDir); this.emit = emit; this.hub = hub; this.sessions = new Map();
    this.PWSH = findBin([process.env.OC_PWSH, 'pwsh', IS_WIN && 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/opt/pwsh/pwsh'].filter(Boolean));
    this.WINPS = IS_WIN ? findBin(['powershell.exe']) : null;
    setInterval(() => this.reap(), 10 * 60e3).unref();
  }
  sess(pid, side, worker = 0) {
    const k = `${pid}|${side}${worker ? '|w' + worker : ''}`;
    if (this.agents?.online(pid)) { const rk = 'R:' + k; if (!this.sessions.has(rk)) this.sessions.set(rk, new RemoteSession(k, this)); return this.sessions.get(rk); }
    if (!this.sessions.has(k)) this.sessions.set(k, new Session(k, this)); return this.sessions.get(k);
  }
  /* agent came online or went offline: sessions of the other kind no longer apply */
  agentChanged(pid, online) {
    for (const [k, s] of this.sessions) { if (s.pid !== pid) continue; if (online && !s.remote) s.stop(); if (!online && s.remote) { s.reset(); this.sessions.delete(k); } }
    this.changed(pid);
  }
  agentExit(pid, key) { const s = this.sessions.get('R:' + key); if (s) { s.reset(); this.changed(pid); } }
  info(pid) {
    const out = {}; const remote = !!this.agents?.online(pid);
    for (const [k, s] of this.sessions) if (s.pid === pid && !/\|w\d+$/.test(k) && !!s.remote === remote) out[s.side] = { running: !!s.proc, account: s.account, tenantId: s.tenantId, connected: s.connected, shell: s.shell?.version || null, where: s.remote ? 'vm' : 'hub' };
    if (remote) out._agent = this.agents.status(pid);
    return out;
  }
  changed(pid) { this.emit({ type: 'sessions', person: pid, sessions: this.info(pid) }); }
  stopAll(pid) { for (const s of this.sessions.values()) if (!pid || s.pid === pid) s.stop(); }
  /* PowerShell available somewhere for this person: on their VM (agent) or on the hub */
  canRun(pid) { return !!this.PWSH || !!this.agents?.online(pid); }
  reap() { const idle = Date.now() - 4 * 3600e3; for (const [k, s] of this.sessions) if (/\|w\d+$/.test(k) && s.lastUsed < idle) { s.stop(); this.sessions.delete(k); } }

  /* How many workers a task may really use. Parallel needs app-only auth for workers 2..N. */
  workers(wave, side) {
    const want = Math.max(1, Math.min(Number(wave.settings.workers || this.hub().parallel?.defaultWorkers || 1), Number(this.hub().parallel?.maxWorkers || 8)));
    if (wave.demo || want === 1) return { n: want, why: '' };
    const a = this.hub().parallel?.appAuth || {};
    const org = /source/.test(side) ? a.sourceOrg : a.targetOrg;
    if (!a.appId || !a.certThumbprint || !org) return { n: 1, why: 'Parallel workers need app-only certificate sign-in for this tenant (Settings > Parallel). Running with 1 worker.' };
    if (/-spo$/.test(side)) return { n: 1, why: 'SharePoint steps run with 1 worker unless your SharePoint module supports certificate sign-in.' };
    return { n: want, why: '' };
  }

  async ensureWorker(pid, side, k, wave, log) {
    const s = this.sess(pid, side, k);
    if (s.connected.app) return s;
    const a = this.hub().parallel.appAuth, org = /source/.test(side) ? a.sourceOrg : a.targetOrg;
    const tid = /source/.test(side) ? wave.settings.source.tenantId : wave.settings.target.tenantId;
    await s.run(PS.wrap({ appId: a.appId, thumb: a.certThumbprint, org, tenantId: tid }, PS.connectWorker), l => log(`[w${k + 1}] ${l}`));
    s.connected.app = true; s.connected.exo = true; return s;
  }
}

module.exports = { Runner, Session, RemoteSession, findBin };
