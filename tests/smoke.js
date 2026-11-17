'use strict';
/* End-to-end smoke test used by GitHub Actions (and locally: node tests/smoke.js).
   Starts a hub in live mode on a temp folder, signs in, checks the main pages,
   connects a sub-hub agent, runs a PowerShell step on the "VM", disconnects it and checks the hub takes over. */
const { spawn } = require('child_process'), path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const ROOT = path.join(__dirname, '..'); const PORT = 4471 + Math.floor(Math.random() * 200); const B = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-smoke-'));
const env = { ...process.env, OC_PORT: String(PORT), OC_PORT_STRICT: '1', OC_DATA: DATA, OC_LIVE: '1', OC_AGENT_TIMEOUT_MS: '6000' };
let cookie = '';
async function api(method, p, body) { const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', 'X-OC': '1', cookie }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } if (!r.ok) { const e = new Error(`${method} ${p} -> ${r.status} ${j.error || t}`); e.status = r.status; throw e; } return j; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const procs = [];
function start(args, name) { const p = spawn(process.execPath, args, { cwd: ROOT, env }); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('exit', c => { if (c && c !== null && !p.killed) console.log(`${name} exited ${c}\n${out}`); }); procs.push(p); p.log = () => out; return p; }
(async () => {
  const hub = start(['server.js'], 'hub');
  for (let i = 0; i < 40; i++) { try { await fetch(B + '/api/me'); break; } catch { await sleep(250); } }
  const me = await fetch(B + '/api/me').then(r => r.json()); assert.equal(me.live, true); assert.ok(me.demoPeople.length >= 9, 'team loaded'); console.log('ok  hub up in live mode, team of', me.demoPeople.length);
  await api('POST', '/api/auth/demo', { pid: 'se-priyanshu' }); console.log('ok  signed in');
  for (const p of ['/api/home', '/api/waves', '/api/team', '/api/calendar', '/api/plan', '/api/rules']) await api('GET', p); console.log('ok  main pages answer');
  const bad = await api('PUT', '/api/hub', { hub: { auth: { mode: 'entra' } } }).catch(e => e); assert.equal(bad.status, 400, 'switching to Entra without IDs is refused'); console.log('ok  Microsoft sign-in cannot be switched on half-configured');
  const chk = await api('GET', '/api/auth/check'); assert.ok(chk.checks.length >= 4); console.log('ok  sign-in setup check');
  const pwsh = ['pwsh', '/opt/pwsh/pwsh', '/usr/bin/pwsh'].find(c => { try { return require('child_process').spawnSync(c, ['-v']).status === 0; } catch { return false; } });
  if (!pwsh) { console.log('skip agent test: PowerShell 7 not installed here'); return done(); }
  const k = await api('POST', '/api/agent/token', {}); assert.match(k.token, /^ocp_/);
  const rej = await fetch(B + '/api/waves', { headers: { Authorization: `Bearer ${k.token}` } }); assert.equal(rej.status, 403, 'agent key cannot use the rest of the API'); console.log('ok  agent key is limited to the agent link');
  env.OC_PWSH = pwsh; const ag = start(['agent.js', '--hub', B, '--key', k.token], 'agent');
  for (let i = 0; i < 40 && !(await api('GET', '/api/agent/me')).status.online; i++) await sleep(250);
  assert.ok((await api('GET', '/api/agent/me')).status.online, 'agent online'); console.log('ok  agent connected');
  let t = await api('POST', '/api/agent/test', {}); assert.equal(t.where, 'vm'); assert.ok(t.ps); console.log('ok  PowerShell step ran on the VM (agent), PowerShell', t.ps);
  const team = await api('GET', '/api/team'); assert.ok(team.find(p => p.id === 'se-priyanshu').agent.online, 'team shows VM online'); console.log('ok  team page shows the VM online');
  ag.kill(); await sleep(9000);
  assert.equal((await api('GET', '/api/agent/me')).status.online, false); t = await api('POST', '/api/agent/test', {}); assert.equal(t.where, 'hub'); console.log('ok  VM offline -> the hub runs the step');
  done();
})().catch(e => { console.error('FAILED:', e.message); for (const p of procs) console.error(p.log().slice(-2000)); done(1); });
function done(code = 0) { for (const p of procs) try { p.kill(); } catch { } try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { } if (!code) console.log('\nSmoke test passed.'); process.exit(code); }
