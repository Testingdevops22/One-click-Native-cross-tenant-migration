'use strict';
/* Sub-hub link: the hub side of the agent that runs on each engineer's VM.
   The agent (agent.js) calls OUT to the hub over HTTPS, so engineer VMs never need to accept connections
   and do not need to reach each other. Transport is plain long-polling, which passes proxies and firewalls:
     GET  /api/agent/poll    -> waits up to 25 s for commands for this person ({op:'run'|'stop'|'stopAll'})
     POST /api/agent/events  -> lines, results and job ends coming back from the VM
   While a person's agent is online, all of that person's PowerShell sessions run on their VM (their identity,
   their trusted IP, their sign-in pop-up). When it is offline, the hub runs them itself as before. */
const crypto = require('crypto');

const ONLINE_MS = Number(process.env.OC_AGENT_TIMEOUT_MS) || 40000;

class AgentHub {
  constructor({ emit }) { this.emit = emit; this.agents = new Map(); setInterval(() => this.sweep(), Math.min(10000, ONLINE_MS / 2)).unref(); }
  a(pid) { if (!this.agents.has(pid)) this.agents.set(pid, { pid, lastSeen: 0, queue: [], waiter: null, jobs: new Map(), info: {} }); return this.agents.get(pid); }
  online(pid) { const a = this.agents.get(pid); return !!a && Date.now() - a.lastSeen < ONLINE_MS; }
  status(pid) { const a = this.agents.get(pid); if (!a || !a.lastSeen) return { online: false }; return { online: this.online(pid), host: a.info.host || '', user: a.info.user || '', version: a.info.version || '', pwsh: a.info.pwsh || '', since: a.since || null, lastSeen: new Date(a.lastSeen).toISOString() }; }

  /* agent side calls */
  poll(pid, info, res) {
    const a = this.a(pid); const was = this.online(pid);
    a.lastSeen = Date.now(); a.info = { ...a.info, ...info };
    if (!was) { a.since = new Date().toISOString(); this.emit({ type: 'agent', who: pid, status: this.status(pid) }); this.onChange?.(pid, true); }
    if (a.waiter) { try { a.waiter.end(JSON.stringify({ commands: [] })); } catch { } a.waiter = null; }
    if (a.queue.length || !was) return this.flush(a, res);
    a.waiter = res;
    const t = setTimeout(() => { if (a.waiter === res) { a.waiter = null; a.lastSeen = Date.now(); try { res.end(JSON.stringify({ commands: [] })); } catch { } } }, 25000);
    res.on('close', () => { clearTimeout(t); if (a.waiter === res) a.waiter = null; });
  }
  flush(a, res) { const cmds = a.queue.splice(0); try { res.end(JSON.stringify({ commands: cmds })); } catch { a.queue.unshift(...cmds); } }
  push(pid, cmd) { const a = this.a(pid); a.queue.push(cmd); if (a.waiter) { const w = a.waiter; a.waiter = null; this.flush(a, w); } }
  events(pid, list) {
    const a = this.a(pid); a.lastSeen = Date.now();
    for (const ev of list || []) {
      if (ev.t === 'emit') { if (ev.ev && typeof ev.ev === 'object') this.emit({ ...ev.ev, person: pid, viaAgent: true }); continue; }
      if (ev.t === 'exit') { this.onExit?.(pid, ev.key); continue; }
      const j = a.jobs.get(ev.jid); if (!j) continue;
      if (ev.t === 'line') { j.lines.push(ev.s); j.onLine?.(ev.s); }
      else if (ev.t === 'end') {
        a.jobs.delete(ev.jid);
        if (ev.ok) j.resolve({ results: ev.results || [], lines: j.lines });
        else { const e = new Error(ev.msg || 'PowerShell error on the engineer VM'); e.lines = j.lines; j.reject(e); }
      }
    }
  }

  /* hub side calls */
  run(pid, key, script, onLine) {
    if (!this.online(pid)) return Promise.reject(new Error('Your VM (sub-hub agent) is offline. Start it again, or stop it so the hub runs the step.'));
    const jid = crypto.randomBytes(6).toString('hex');
    return new Promise((resolve, reject) => {
      this.a(pid).jobs.set(jid, { resolve, reject, onLine, lines: [], key, at: Date.now() });
      this.push(pid, { op: 'run', jid, key, b64: Buffer.from(script, 'utf8').toString('base64') });
    });
  }
  stop(pid, key) { if (this.online(pid)) this.push(pid, { op: 'stop', key }); }
  stopAll(pid) { if (this.online(pid)) this.push(pid, { op: 'stopAll' }); }
  sweep() {
    for (const a of this.agents.values()) {
      if (a.lastSeen && !this.online(a.pid)) {
        if (a.jobs.size) { const e = new Error('Lost contact with the engineer VM (sub-hub agent) while this step was running. Check the VM, then Retry.'); for (const j of a.jobs.values()) j.reject(e); a.jobs.clear(); }
        if (!a.offlineSent) { a.offlineSent = true; this.emit({ type: 'agent', who: a.pid, status: this.status(a.pid) }); this.onChange?.(a.pid, false); }
      } else a.offlineSent = false;
    }
  }
}

module.exports = { AgentHub };
