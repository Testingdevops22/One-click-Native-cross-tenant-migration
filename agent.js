'use strict';
/* One-Click Migration v2 - sub-hub agent.
   Runs on an engineer's own VM. It calls OUT to the hub (no inbound port, VMs never talk to each other),
   picks up that engineer's PowerShell steps, runs them here with the engineer's own sign-in pop-up,
   and streams the output, results and status back to the hub.

   Start it with start.ps1 -Agent -Hub https://<hub>:4370 -Key <key from "Connect my VM">
   or directly:  node agent.js --hub https://<hub>:4370 --key ocp_...  [--insecure]
   --insecure accepts a self-signed hub certificate (use only on the client network). */
const http = require('http'), https = require('https'), os = require('os'), path = require('path'), fs = require('fs');
const { Session, findBin } = require('./lib/runner');
const VERSION = require('./package.json').version;

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const HUB = String(arg('hub', process.env.OC_HUB || '')).replace(/\/+$/, '');
/* the hub listens on IPv4 127.0.0.1; "localhost" can resolve to IPv6 ::1 first on macOS and be refused */
const HUB_URL = HUB.replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
const KEY = String(arg('key', process.env.OC_AGENT_KEY || ''));
const INSECURE = !!arg('insecure', process.env.OC_INSECURE === '1');
if (!/^https?:\/\//.test(HUB) || !/^ocp_/.test(KEY)) { console.error('\n  Usage: node agent.js --hub https://<hub>:4370 --key ocp_...   (get the key from the hub: Team > Connect my VM)\n'); process.exit(1); }
if (HUB.startsWith('http://') && !/\/\/(127\.0\.0\.1|localhost)[:/]/.test(HUB)) console.log('  ! The hub address is not HTTPS: the key travels in clear text. Use HTTPS on the client network.');

const ROOT = __dirname, DATA = path.join(os.homedir(), '.oneclick-agent'); fs.mkdirSync(DATA, { recursive: true });
const IS_WIN = process.platform === 'win32';
const local = {
  root: ROOT, dataDir: DATA, hub: () => ({ parallel: {} }),
  PWSH: findBin([process.env.OC_PWSH, 'pwsh', IS_WIN && 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/opt/pwsh/pwsh'].filter(Boolean)),
  WINPS: IS_WIN ? findBin(['powershell.exe']) : null,
  emit: ev => queue({ t: 'emit', ev }), changed: () => { }, exited: key => queue({ t: 'exit', key }),
};
if (!local.PWSH) { console.error('\n  PowerShell 7 was not found on this VM. Run start.ps1 -Modules first.\n'); process.exit(1); }
const sessions = new Map();
const sess = key => { if (!sessions.has(key)) { const s = new Session(key, local); sessions.set(key, s); } return sessions.get(key); };

/* ---- http ---- */
function req(method, p, body, timeout = 35000) {
  return new Promise((resolve, reject) => {
    const u = new URL(HUB_URL + p); const lib = u.protocol === 'https:' ? https : http; const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = lib.request(u, { method, timeout, rejectUnauthorized: !INSECURE, headers: { Authorization: `Bearer ${KEY}`, 'X-OC': '1', 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      let t = ''; res.setEncoding('utf8'); res.on('data', d => t += d); res.on('end', () => { if (res.statusCode >= 400) { const e = new Error((() => { try { return JSON.parse(t).error; } catch { return t.slice(0, 200); } })() || `HTTP ${res.statusCode}`); e.status = res.statusCode; return reject(e); } try { resolve(t ? JSON.parse(t) : {}); } catch { resolve({}); } });
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', reject); if (data) r.write(data); r.end();
  });
}

/* ---- events back to the hub (batched) ---- */
let out = [], sending = false;
function queue(ev) { out.push(ev); if (out.length > 200) flush(); }
async function flush() {
  if (sending || !out.length) return; sending = true; const batch = out.splice(0, 500);
  try { await req('POST', '/api/agent/events', { events: batch }, 20000); } catch (e) { out.unshift(...batch); if (out.length > 20000) out.splice(0, out.length - 20000); }
  sending = false;
}
setInterval(flush, 300).unref();

/* ---- commands ---- */
function handle(c) {
  if (c.op === 'run') {
    const s = sess(c.key); const script = Buffer.from(c.b64, 'base64').toString('utf8');
    console.log(`  > ${new Date().toLocaleTimeString()}  ${c.key.split('|').slice(1).join(' ')}  step started`);
    s.run(script, line => queue({ t: 'line', jid: c.jid, s: line }))
      .then(r => { queue({ t: 'end', jid: c.jid, ok: true, results: r.results }); console.log(`  ✓ ${new Date().toLocaleTimeString()}  ${c.key.split('|').slice(1).join(' ')}  done`); })
      .catch(e => { queue({ t: 'end', jid: c.jid, ok: false, msg: e.message }); console.log(`  ✗ ${new Date().toLocaleTimeString()}  ${c.key.split('|').slice(1).join(' ')}  ${e.message}`); })
      .finally(flush);
  } else if (c.op === 'stop') { const s = sessions.get(c.key); if (s) { s.stop(); sessions.delete(c.key); } }
  else if (c.op === 'stopAll') { for (const s of sessions.values()) s.stop(); sessions.clear(); }
}

let backoff = 1000, announced = false;
async function loop() {
  for (;;) {
    try {
      const q = new URLSearchParams({ host: os.hostname(), user: os.userInfo().username, v: VERSION, pwsh: local.PWSH.version });
      const r = await req('GET', '/api/agent/poll?' + q);
      if (!announced) { announced = true; console.log(`\n  Connected to ${HUB}. Your PowerShell steps now run on this VM (${os.hostname()}).\n  Leave this window open. Ctrl+C disconnects (the hub then runs the steps itself).\n`); }
      backoff = 1000; for (const c of r.commands || []) handle(c);
    } catch (e) {
      if (e.status === 401 || e.status === 403) { console.error(`\n  The hub refused this key (${e.message}). Create a new one: Team > Connect my VM.\n`); process.exit(2); }
      if (announced) { announced = false; console.log(`  ! Lost the hub (${e.message}). Reconnecting...`); }
      else if (backoff === 1000) console.log(`  Waiting for the hub at ${HUB} (${e.code || e.message})${/self.signed|certificate/i.test(e.message) ? ' - the hub uses a self-signed certificate: add --insecure (-Insecure in start.ps1) or trust the certificate' : ''}`);
      await new Promise(r => setTimeout(r, backoff)); backoff = Math.min(backoff * 2, 15000);
    }
  }
}
console.log(`\n  One-Click Migration v2 - sub-hub agent ${VERSION}\n  VM: ${os.hostname()}   PowerShell: ${local.PWSH.version}${local.WINPS ? ' + Windows PowerShell ' + local.WINPS.version : ''}`);
process.on('SIGINT', () => { for (const s of sessions.values()) s.stop(); setTimeout(() => process.exit(0), 500); });
loop();
