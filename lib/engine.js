'use strict';
/* Phase engine: runs a wave's phase task by task, in parallel where the plan allows, stops at gates,
   keeps reports as data, records runbook evidence, and raises alerts. Also owns presence and the daily scheduler. */
const path = require('path'), fs = require('fs');
const PS = require('./ps'), RULES = require('./rules'), DEMO = require('./demo'), PIM = require('./pim');
const { PHASES, taskById, included } = require('./phases');
const { phaseState, dueFor, allEvents, phaseDate } = require('./calendar');
const { lc, sleep, chunk, fillName, batchName, ymdLocal, addDays, toCsv } = require('./util');

/* Which service each script needs, and on which session. Steps connect it themselves before running (Engine.ctx -> ensure). */
const NEEDS = {
  groupMembers: 'source', preflightSource: 'source', sourceStats: 'source', forwardingCheck: 'source',
  preflightTarget: 'target', createBatch: 'target', inProgress: 'target', batchStatus: 'target', approveSkipped: 'target',
  removeMigrationUsers: 'target', completeBatch: 'target', reapplyDelegations: 'target',
  odbCheck: ['source-spo', 'target-spo'], compatibility: 'target-spo', odbUploadMap: 'target-spo', odbStartMoves: 'source-spo', odbMoveState: 'source-spo',
};
const EXO_KEYS = new Set(Object.entries(NEEDS).filter(([, v]) => [].concat(v).some(x => !/-spo$/.test(x))).map(([k]) => k));
const SIDE_ORDER = ['source', 'target', 'source-spo', 'target-spo'];
const firstLine = e => String(e?.message || e || '').split('\n').map(x => x.trim()).filter(Boolean)[0] || 'unknown error';

const SCOPED = { has: k => /^(inprogress$|preflight\.|odb\.provisioning$|quest\.|map\.)/.test(k) }; /* reports that can be produced in more than one phase are stored per phase */
class StopError extends Error { }

class Engine {
  constructor({ store, runner, notifier, emit, root }) {
    Object.assign(this, { store, runner, notifier, emit, root });
    this.running = new Map(); this.presence = new Map(); this.locks = new Map();
    this.timer = setInterval(() => this.tick().catch(e => console.error('scheduler', e.message)), 60e3); this.timer.unref?.();
  }
  hub() { return this.store.hub(); }
  /* one sign-in at a time per engineer, so device codes never pile up */
  lock(pid, fn) { const prev = this.locks.get(pid) || Promise.resolve(); const p = prev.then(fn, fn); this.locks.set(pid, p.catch(() => { })); return p; }
  hubUrl() { return (this.hub().publicUrl || '').replace(/\/+$/, ''); }
  reportsCfg() { try { return JSON.parse(fs.readFileSync(path.join(this.root, 'config', 'reports.json'), 'utf8')); } catch { return {}; } }

  /* ---------------- names ---------------- */
  names(w) {
    const s = w.settings, preload = phaseDate(w, this.hub(), 't14') || ymdLocal();
    return { batch: w.data?.batch?.name || batchName(w, preload), collection: `3rd-${s.batch || 'MASS001'}-${s.subBatch || '001'}-${(s.region || 'GLOBAL').toUpperCase()}`, proofpoint: `${(s.tooling || '1st')}-${s.batch || 'MASS001'}-${(s.region || 'GLOBAL').toUpperCase()}` };
  }
  reportFileName(w, rep, extra = {}) {
    const cfg = this.reportsCfg()[rep.baseKey || rep.key] || {}; const pattern = extra.split ? (cfg.splitFile || `${cfg.file || rep.key + '.csv'}_{value}`) : (cfg.file || `${rep.key}.csv`);
    return fillName(pattern, w, { date: ymdLocal(rep.updated ? new Date(rep.updated) : new Date()), batchName: this.names(w).batch, phase: rep.phaseLabel || '', value: extra.value || '' });
  }

  /* ---------------- people for an alert ---------------- */
  audience(w, phase, to, actor) {
    const store = this.store, ids = new Set();
    const assignee = (phase && w.assign?.[phase]) || w.owner || actor?.id;
    if (to === 'assignee' || to === 'hierarchy') { if (assignee) ids.add(assignee); if (actor) ids.add(actor.id); }
    if (to === 'hierarchy') { for (const pid of [...ids]) for (const p of store.chain(pid)) ids.add(p.id); if (w.owner) { ids.add(w.owner); for (const p of store.chain(w.owner)) ids.add(p.id); } }
    if (Array.isArray(to)) to.forEach(x => ids.add(x));
    return [...ids].map(i => store.person(i)).filter(Boolean);
  }

  /* ---------------- task context ---------------- */
  ctx(w, task, run, person) {
    const eng = this, store = this.store, demo = !!w.demo;
    const ctx = {
      w, demo, task, by: person?.email || person?.name || 'system', person, names: this.names(w),
      log: t => { store.log(w, task.id, t); eng.emit({ type: 'log', wave: w.id, task: task.id, text: t, at: Date.now() }); },
      save: () => { store.saveWave(w); eng.emit({ type: 'wave', wave: w.id }); },
      signedIn: side => demo || !!eng.runner.sess(person.id, side).connected.graph,
      connected: side => demo ? !!w.data._demoConnected : !!eng.runner.sess(person.id, side).connected[/-spo$/.test(side) ? 'spo' : 'exo'],
      account: side => eng.runner.sess(person.id, side).account,
      pimRecord: (side, rows) => { PIM.record(w, side, rows, person?.email || person?.name); ctx.save(); },
      /* Make sure Exchange Online (source/target) or SharePoint Online (source-spo/target-spo) is connected in this engineer's session.
         Asks for the sign-in itself if needed. Never waits for PIM: if a role is missing the connect simply fails with a clear reason. */
      async ensure(side) {
        if (run.stop) throw new StopError('Stopped');
        const spo = /-spo$/.test(side), base = side.replace(/-spo$/, ''), service = spo ? 'SharePoint Online' : 'Exchange Online';
        if (demo) { w.data._demoConnected = true; return; }
        const s = eng.runner.sess(person.id, side), done = () => !!s.connected[spo ? 'spo' : 'exo'];
        if (done()) return;
        return eng.lock(person.id, async () => {
          if (done()) return;
          const t = w.settings[base] || {};
          const advice = PIM.check(w, base, spo ? 'spo' : 'exo'); if (advice) ctx.log(advice);
          ctx.log(`Connecting ${service} to the ${base} tenant for "${task.title}"${spo ? '' : (w.settings.signIn === 'device' ? ': a device code will appear' : ': a Microsoft sign-in window will open')}…`);
          eng.emit({ type: 'connect', person: person.id, wave: w.id, side: base, session: side, service, task: task.title });
          const acc = eng.runner.sess(person.id, base).account || t.adminUpn || '';
          let r;
          try {
            if (spo) { if (!t.spoAdminUrl) throw new Error(`no SharePoint admin URL for the ${base} tenant in wave Settings`); r = await s.run(PS.wrap({ adminUrl: t.spoAdminUrl }, PS.connectSpo), l => ctx.log(`  ${l}`)); }
            else r = await s.run(PS.wrap({ upn: acc, device: w.settings.signIn === 'device' }, PS.connectExo), l => ctx.log(`  ${l}`));
          } catch (e) {
            if (e instanceof StopError) throw e;
            const pim = PIM.check(w, base, spo ? 'spo' : 'exo');
            throw new Error(`Could not connect ${service} to the ${base} tenant: ${firstLine(e)}.${pim ? ' ' + pim.replace(' Trying to connect anyway.', '') + ' Activate the role (PIM panel) and run the step again.' : ''}`);
          }
          const info = r.results[r.results.length - 1] || {};
          if (!spo) {
            const want = lc(t.tenantId);
            if (want && info.tenantId && lc(info.tenantId) !== want) { s.stop(); throw new Error(`Exchange Online connected to the wrong tenant (${info.tenantId}) for ${base}. Expected ${t.tenantId}. Sign in with the ${base} admin account and run the step again.`); }
            s.connected.exo = true; if (!s.account && info.account) s.account = info.account; if (!s.tenantId && info.tenantId) s.tenantId = info.tenantId;
          } else s.connected.spo = true;
          ctx.log(`${service} connected (${base}${info.account ? ', ' + info.account : ''}).`);
          eng.store.activity({ person: person.id, action: 'tenant.connect', wave: w.id, waveName: w.name, text: `Connected ${service} (${base}) for ${task.title}` });
          eng.runner.changed(person.id);
        });
      },
      async ps(side, key, params) {
        if (run.stop) throw new StopError('Stopped');
        if (demo) { if (!w.data._fast) await sleep(250 + Math.random() * 300); const r = DEMO.simulate(side, key, params, w); if (key === 'connectExo') w.data._demoConnected = true; ctx.log(`(demo) ${side}: ${key}`); return { result: r, lines: [] }; }
        const spo = /-spo$/.test(side), base = side.replace(/-spo$/, '');
        if (key === 'connectExo' || key === 'connectSpo') { await ctx.ensure(side); return { result: { exo: !spo, spo }, lines: [] }; }
        if (spo || EXO_KEYS.has(key)) await ctx.ensure(side);
        const s = eng.runner.sess(person.id, side);
        if ((key === 'pim' || key === 'pimStatus') && !s.connected.graph) throw new Error(`Sign in to the ${side} tenant first (Sessions bar at the top of the wave) to use PIM.`);
        ctx.log(`${side}: ${key}`);
        const r = await s.run(PS.wrap(params, PS[key]), line => ctx.log(`  ${line}`));
        if (spo || EXO_KEYS.has(key)) { PIM.use(w, base, spo ? 'spo' : 'exo', task); }
        return { result: r.results[r.results.length - 1], lines: r.lines };
      },
      /* split params[field] across workers and merge the results */
      async par(side, key, params, field, label) {
        const all = params[field] || []; if (!all.length) return { rows: [] };
        let n = 1, why = '';
        if (demo) n = Math.max(1, Math.min(Number(w.settings.workers || 1), 8)); else ({ n, why } = eng.runner.workers(w, side));
        if (why) ctx.log(why);
        const parts = chunk(all, n), t0 = Date.now();
        ctx.log(`${label || key}: ${all.length} item(s) on ${parts.length} worker(s)`);
        const runOne = async (part, k) => {
          if (run.stop) throw new StopError('Stopped');
          const p = { ...params, [field]: part };
          if (demo) { if (!w.data._fast) await sleep(Math.min(2500, 200 + part.length * 18)); ctx.log(`  [w${k + 1}] ${part.length} done`); return DEMO.simulate(side, key, p, w); }
          if (k === 0) return (await ctx.ps(side, key, p)).result;
          const s = await eng.runner.ensureWorker(person.id, side, k, w, ctx.log);
          const r = await s.run(PS.wrap(p, PS[key]), line => ctx.log(`  [w${k + 1}] ${line}`)); return r.results[r.results.length - 1];
        };
        const res = await Promise.all(parts.map(runOne));
        const out = {}; for (const r of res) for (const [k, v] of Object.entries(r || {})) { if (Array.isArray(v)) out[k] = (out[k] || []).concat(v); else if (!(k in out)) out[k] = v; }
        ctx.log(`${label || key}: finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        (w.tasks[task.id].workers = Math.max(w.tasks[task.id].workers || 1, parts.length));
        return out;
      },
      async poll(fn) {
        const every = demo ? (w.data._fast ? 0 : 1500) : Math.max(20, Number(w.settings.pollSeconds || 60)) * 1000;
        for (let n = 1; ; n++) {
          if (run.stop) throw new StopError('Stopped');
          const done = await fn();
          w.tasks[task.id].note = `Checked ${n} time(s), last at ${new Date().toLocaleTimeString()}`; ctx.save();
          if (done) return;
          if (w.tasks[task.id].continueNow) { delete w.tasks[task.id].continueNow; ctx.log('Continuing without waiting (engineer choice).'); return; }
          for (let t = 0; t < every; t += 500) { if (run.stop) throw new StopError('Stopped'); await sleep(500); }
        }
      },
      rules(st) { w.lookup = ctx.lookup; const f = RULES.evaluate(w, st); delete w.lookup; w.findings = (w.findings || []).filter(x => x.stage !== st).concat(f); return f; },
      applyBlocks(st) { for (const f of w.findings.filter(x => x.stage === st && x.level === 'block' && x.user)) { const k = lc(f.user); for (const u of w.users.filter(u => [u.s, u.t, u.sSmtp, u.tSmtp].some(x => lc(x) === k))) if (!u.excluded) u.excluded = f.title + (f.msg ? `: ${f.msg}` : ''); } },
      userWarn: (u, st) => w.findings.some(f => f.stage === st && f.level === 'warn' && lc(f.user) === lc(u.s)),
      lookup(a) { const k = lc(a); if (!k) return null; return w.users.find(u => [u.s, u.t, u.sSmtp, u.tSmtp].some(x => lc(x) === k)) || null; },
      applyMig(rows) { for (const r of rows) { const u = ctx.lookup(r.u); if (u) u.mig = { status: r.status, pct: r.pct, error: r.error || r.errorSummary || '', skipped: r.skipped, detail: r.state }; } },
      completed: () => w.users.filter(u => !u.excluded && /^Completed/i.test(u.mig?.status || '')),
      reportCfg: key => eng.reportsCfg()[key] || {},
      report(key, rep) {
        const full = SCOPED.has(key) ? `${task.phase}.${key}` : key;
        const r = store.saveReport(w, { key: full, baseKey: key, phase: task.phase, phaseLabel: task.phaseLabel, task: task.id, by: ctx.by, ...rep });
        r.fileName = eng.reportFileName(w, r); w.reports[full].fileName = r.fileName; store.saveReport(w, r);
        ctx.log(`Report saved: ${r.title} (${r.rows.length} rows) -> ${r.fileName}`);
        eng.emit({ type: 'report', wave: w.id, key: full });
        return r;
      },
      async notify(event, { title, text, facts, attach = [], to = 'hierarchy', phase }) {
        const people = eng.audience(w, phase || task.phase, to, person);
        const atts = attach.map(k => store.report(w, SCOPED.has(k) ? `${phase || task.phase}.${k}` : k)).filter(Boolean).map(r => ({ name: r.fileName, type: 'text/csv', data: toCsv(r.rows, r.columns) }));
        const rec = await eng.notifier.send(event, { title, text, facts, wave: w.id, url: eng.hubUrl() ? `${eng.hubUrl()}/#/wave/${w.id}/${phase || task.phase}` : '' }, people, atts);
        ctx.log(`Alert "${title}" -> ${people.map(p => p.name).join(', ') || 'nobody'}: ${rec.summary}`);
        return rec;
      },
      async teamScript(slot, params) {
        const rel = w.settings.teamScripts?.[slot];
        if (demo) { if (!w.data._fast) await sleep(400); return { ok: false, message: `Demo: the team "${slot}" script would run here once its path is set.` }; }
        if (!rel) return { ok: false, message: `Set the "${slot}" script path in wave Settings > Team scripts to run it from here.` };
        const full = path.isAbsolute(rel) ? rel : path.join(w.settings.teamScriptsDir || '', rel);
        await ctx.ps('target', 'teamScript', { path: full, params });
        return { ok: true };
      },
      async proofpoint(users, batch) {
        if (demo) { if (!w.data._fast) await sleep(400); return { status: 'accepted (demo)' }; }
        const ep = process.env.PROOFPOINT_ENDPOINT, key = process.env.PROOFPOINT_API_KEY;
        if (!ep || !key) throw new Error('Set PROOFPOINT_ENDPOINT and PROOFPOINT_API_KEY on the hub (then restart), or skip this task.');
        const r = await fetch(ep, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: key }, body: JSON.stringify({ users, batch }) });
        const t = await r.text(); if (!r.ok) throw new Error(`Proofpoint workflow answered ${r.status}: ${t.slice(0, 300)}`);
        return { status: r.status };
      },
    };
    return ctx;
  }

  /* ---------------- running ---------------- */
  isRunning(w, phase) { return phase ? this.running.has(`${w.id}:${phase}`) : [...this.running.keys()].some(k => k.startsWith(w.id + ':')); }
  canApprove(person) { const roles = this.hub().approvals?.roles || ['lead', 'manager']; return roles.includes(person.role); }

  async runTask(w, t, run, person) {
    const ss = (w.tasks[t.id] = w.tasks[t.id] || { state: 'idle' });
    Object.assign(ss, { state: 'running', started: new Date().toISOString(), ended: null, error: null, wait: null, summary: '', by: person.id, workers: 1 });
    this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id });
    const ctx = this.ctx(w, t, run, person);
    try {
      ctx.log(`${t.phaseLabel} · ${t.title}: started by ${ctx.by}`);
      if (!w.demo && !(t.scripts || []).some(k => /^connect/.test(k))) {
        const sides = new Set((t.scripts || []).flatMap(k => [].concat(NEEDS[k] || [])));
        const order = SIDE_ORDER.filter(x => sides.has(x));
        for (const side of order) {
          try { await ctx.ensure(side); }
          catch (e) { if (/-spo$/.test(side) && order.some(x => !/-spo$/.test(x))) ctx.log(`${e.message} Continuing with the Exchange part.`); else throw e; }
        }
      }
      const r = (await t.run.call(t, ctx)) || {};
      Object.assign(ss, { summary: r.summary || '', counts: r.counts || {}, ended: new Date().toISOString() });
      const ackStages = { 't14.import': ['import'], 't14.preflight': ['preflight', 'delegations'] }[t.id] || [];
      const warns = (w.findings || []).filter(f => f.level === 'warn' && ackStages.includes(f.stage));
      if (r.needsAttention) { ss.state = 'waiting'; ss.wait = 'attention'; }
      else if (r.skipped) ss.state = 'skipped';
      else if (t.gate === 'after') { ss.state = 'waiting'; ss.wait = 'review'; }
      else if (t.gate === 'handoff') { ss.state = 'waiting'; ss.wait = 'handoff'; }
      else if (warns.length && !ss.acked) { ss.state = 'waiting'; ss.wait = 'ack'; }
      else ss.state = 'done';
      ctx.log(`${t.title}: ${ss.state}${ss.wait ? ' (' + ss.wait + ')' : ''}. ${ss.summary}`);
      this.store.audit(w, { person: person.id, action: 'task.' + ss.state, task: t.id, summary: ss.summary });
      this.store.activity({ person: person.id, action: 'task.' + ss.state, wave: w.id, waveName: w.name, task: t.id, text: `${t.phaseLabel} ${t.title}: ${ss.summary}` });
      if (ss.state === 'waiting') this.notifier.send('approvalNeeded', { title: `Waiting for you: ${t.title}`, text: `${w.name}, ${t.phaseLabel}. ${ss.summary}`, wave: w.id, url: this.hubUrl() ? `${this.hubUrl()}/#/wave/${w.id}/${t.phase}` : '' }, this.audience(w, t.phase, 'hierarchy', person)).catch(() => { });
    } catch (e) {
      Object.assign(ss, { state: e instanceof StopError ? 'idle' : 'failed', error: e.message, ended: new Date().toISOString() });
      ctx.log(`${t.title}: ${ss.state}: ${e.message}`);
      this.store.audit(w, { person: person.id, action: e instanceof StopError ? 'task.stopped' : 'task.failed', task: t.id, error: e.message });
      this.store.activity({ person: person.id, action: 'task.failed', wave: w.id, waveName: w.name, task: t.id, text: `${t.phaseLabel} ${t.title} failed: ${e.message}` });
      if (!(e instanceof StopError)) this.notifier.send('taskFailed', { title: `Failed: ${t.title}`, text: `${w.name}, ${t.phaseLabel}: ${e.message}`, wave: w.id, url: this.hubUrl() ? `${this.hubUrl()}/#/wave/${w.id}/${t.phase}` : '' }, this.audience(w, t.phase, 'hierarchy', person)).catch(() => { });
    }
    this.evidence(w, t, ss, person);
    this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id });
    return ss.state;
  }

  evidence(w, t, ss, person) {
    w.evidence = (w.evidence || []).filter(e => e.task !== t.id || (e.shots || []).length);
    const prev = (w.evidence || []).find(e => e.task === t.id);
    const logTail = this.store.readLog(w, t.id, 30).split('\n').filter(Boolean).slice(-25).map(l => l.replace(/^\S+\s+/, ''));
    const rec = { task: t.id, phase: t.phase, title: t.title, at: new Date().toISOString(), by: person.id, byName: person.name, state: ss.state, summary: ss.summary || ss.error || '', scripts: t.scripts || [], log: logTail, shots: prev?.shots || [] };
    w.evidence = (w.evidence || []).filter(e => e.task !== t.id).concat(rec);
  }

  async runPhase(w, phaseId, person, { from } = {}) {
    const key = `${w.id}:${phaseId}`; if (this.running.has(key)) return;
    const phase = PHASES.find(p => p.id === phaseId); if (!phase) throw new Error('Unknown phase');
    const run = { stop: false, by: person.id }; this.running.set(key, run);
    w.tasks = w.tasks || {};
    this.store.activity({ person: person.id, action: 'phase.run', wave: w.id, waveName: w.name, phase: phaseId, text: `Started ${phase.label} for ${w.name}` });
    this.emit({ type: 'wave', wave: w.id });
    try {
      const tasks = phase.tasks.map(t => taskById(t.id));
      for (let i = 0; i < tasks.length;) {
        const g = tasks[i].group; let j = i + 1; if (g) while (j < tasks.length && tasks[j].group === g) j++;
        const batch = tasks.slice(i, j); i = j;
        const todo = batch.filter(t => !['done', 'skipped'].includes(w.tasks[t.id]?.state));
        if (!todo.length) continue;
        if (run.stop) break;
        if (todo.some(t => w.tasks[t.id]?.state === 'waiting')) break;
        let gated = false;
        for (const t of todo) if (t.gate === 'before' && !w.tasks[t.id]?.approved) {
          const list = t.preview ? t.preview(w) : null;
          if (list && !list.length) continue;
          w.tasks[t.id] = { ...(w.tasks[t.id] || {}), state: 'waiting', wait: 'approval', summary: list ? `${list.length} user(s) to approve` : 'Needs approval' };
          this.notifier.send('approvalNeeded', { title: `Approval needed: ${t.title}`, text: `${w.name} ${phase.label}. ${w.tasks[t.id].summary}. Only a lead or manager can approve.`, wave: w.id, url: this.hubUrl() ? `${this.hubUrl()}/#/wave/${w.id}/${phaseId}` : '' }, this.audience(w, phaseId, 'hierarchy', person)).catch(() => { });
          gated = true;
        }
        if (gated) { this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id }); break; }
        const states = await Promise.all(todo.map(t => this.runTask(w, t, run, person)));
        const blocking = todo.filter((t, k) => !['done', 'skipped'].includes(states[k]) && !(t.optional && states[k] === 'failed'));
        if (blocking.length || run.stop) break;
      }
      if (phaseState(w, phaseId) === 'done') {
        this.store.activity({ person: person.id, action: 'phase.done', wave: w.id, waveName: w.name, phase: phaseId, text: `${phase.label} complete for ${w.name}` });
        this.notifier.send('taskDone', { title: `${phase.label} complete: ${w.name}`, text: PHASES.find(p => p.id === phaseId).tasks.map(t => `${t.title}: ${w.tasks[t.id]?.summary || w.tasks[t.id]?.state || '-'}`).join('\n'), wave: w.id, url: this.hubUrl() ? `${this.hubUrl()}/#/wave/${w.id}/${phaseId}` : '' }, this.audience(w, phaseId, 'hierarchy', person)).catch(() => { });
      }
    } finally { this.running.delete(key); this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id }); }
  }
  stop(w, phaseId) { for (const [k, r] of this.running) if (k.startsWith(w.id + ':') && (!phaseId || k.endsWith(':' + phaseId))) r.stop = true; }

  async act(w, taskId, action, person, body = {}) {
    const t = taskById(taskId); if (!t) throw new Error('Unknown task');
    const ss = (w.tasks[t.id] = w.tasks[t.id] || { state: 'idle' });
    if (action === 'continue') { ss.continueNow = true; this.store.saveWave(w); return; }
    if (this.isRunning(w, t.phase) && action !== 'approve') throw new Error('This phase is running. Stop it first.');
    if (action === 'approve') {
      if (ss.state !== 'waiting') throw new Error('This task is not waiting for anyone.');
      if (ss.wait === 'approval' && !this.canApprove(person)) throw new Error('Only a lead or manager can approve this. They have been alerted.');
      const list = t.preview ? t.preview(w) : null;
      const rec = { at: new Date().toISOString(), task: t.id, phase: t.phase, by: person.id, byName: person.name, kind: ss.wait, note: body.note || '', users: list ? list.map(x => x.user) : undefined };
      w.approvals = [...(w.approvals || []), rec];
      if (ss.wait === 'approval') { ss.approved = true; ss.state = 'idle'; } else if (ss.wait === 'ack') { ss.acked = true; ss.state = 'done'; } else if (ss.wait === 'attention') { ss.state = 'idle'; } else { ss.state = 'done'; }
      ss.wait = null; const ev = (w.evidence || []).find(e => e.task === t.id); if (ev) { ev.state = ss.state === 'idle' ? 'approved' : ss.state; ev.summary = `${ev.summary} · ${rec.kind} by ${person.name}${rec.note ? ` (${rec.note})` : ''}`; }
      this.store.audit(w, { person: person.id, action: 'task.approve', task: t.id, rec });
      this.store.activity({ person: person.id, action: 'approve', wave: w.id, waveName: w.name, task: t.id, text: `Approved ${t.title} (${w.name})` });
      this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id });
      if (body.thenRun !== false && !this.isRunning(w, t.phase)) this.runPhase(w, t.phase, person).catch(e => console.error(e));
      return;
    }
    if (action === 'retry') { Object.assign(ss, { state: 'idle', error: null, wait: null }); this.store.audit(w, { person: person.id, action: 'task.retry', task: t.id }); this.store.saveWave(w); this.runPhase(w, t.phase, person).catch(() => { }); return; }
    if (action === 'skip') { if (!t.optional && !this.canApprove(person)) throw new Error('Only optional tasks can be skipped by an engineer; a lead can skip any task.'); Object.assign(ss, { state: 'skipped', wait: null, summary: `Skipped by ${person.name}` }); this.store.audit(w, { person: person.id, action: 'task.skip', task: t.id }); this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id }); return; }
    if (action === 'reset') { w.tasks[t.id] = { state: 'idle' }; this.store.audit(w, { person: person.id, action: 'task.reset', task: t.id }); this.store.saveWave(w); this.emit({ type: 'wave', wave: w.id }); return; }
    throw new Error('Unknown action');
  }

  /* ---------------- wave summary for the UI / MCP ---------------- */
  kpis(w) {
    const us = w.users, inc = us.filter(u => !u.excluded), mig = {};
    for (const u of inc) if (u.mig?.status) { const k = u.mig.status.replace(/With.*$/, ''); mig[k] = (mig[k] || 0) + 1; }
    return { users: us.length, valid: inc.length, invalid: us.length - inc.length, mig, odb: { native: inc.filter(u => u.odb?.route === 'native').length, quest: inc.filter(u => u.odb?.route === 'quest').length, none: inc.filter(u => u.odb?.route === 'none').length } };
  }
  publicWave(w, full = true) {
    const hub = this.hub();
    const phases = PHASES.map(p => ({ id: p.id, label: p.label, title: p.title, desc: p.desc, date: phaseDate(w, hub, p.id), fromSchedule: !!w.phaseDates?.[p.id], team: w.phaseTeams?.[p.id] || null, assignee: w.assign?.[p.id] || w.owner || null, state: phaseState(w, p.id), running: this.running.has(`${w.id}:${p.id}`),
      tasks: p.tasks.map(t => ({ id: t.id, title: t.title, desc: t.desc, gate: t.gate || null, optional: !!t.optional, parallel: !!t.parallel, group: t.group || null, monitor: !!t.monitor, approveText: t.approveText || null, scripts: t.scripts || [], ...(w.tasks?.[t.id] || { state: 'idle' }), preview: full && t.preview && w.tasks?.[t.id]?.state === 'waiting' ? t.preview(w) : undefined })) }));
    const base = { id: w.id, name: w.name, demo: !!w.demo, t0: w.t0, window: w.window || null, programme: w.programme || null, schedule: w.schedule || null, milestones: w.milestones || {}, owner: w.owner, assign: w.assign || {}, archived: !!w.archived, updated: w.updated, settings: w.settings, names: this.names(w), kpis: this.kpis(w), phases, running: this.isRunning(w) };
    if (!full) return base;
    return { ...base, users: w.users, findings: w.findings || [], approvals: w.approvals || [], reports: Object.values(w.reports || {}), evidence: w.evidence || [], pim: PIM.view(w), data: { batch: w.data?.batch, cutoverSent: w.data?.cutoverSent, removeList: w.data?.removeList || [], delegations: (w.data?.delegations || []).length } };
  }

  /* ---------------- presence ---------------- */
  heartbeat(person, info = {}) {
    const now = Date.now(), p = this.presence.get(person.id) || { since: now, activeMs: 0, day: ymdLocal() };
    if (p.day !== ymdLocal()) { p.activeMs = 0; p.day = ymdLocal(); }
    if (p.last && now - p.last < 3 * 60e3) p.activeMs += now - p.last;
    Object.assign(p, { last: now, view: info.view || p.view, wave: info.wave ?? p.wave, task: info.task ?? p.task, visible: info.visible !== false });
    this.presence.set(person.id, p);
  }
  presenceOf(pid) {
    const p = this.presence.get(pid), idle = (this.hub().schedule?.idleMinutes || 15) * 60e3; if (!p) return { status: 'offline' };
    const age = Date.now() - p.last; const running = [...this.running.values()].some(r => r.by === pid);
    return { status: running ? 'working' : age < 2.5 * 60e3 ? (p.visible ? 'online' : 'away') : age < idle ? 'away' : 'offline', last: new Date(p.last).toISOString(), view: p.view, wave: p.wave, activeMinutesToday: Math.round(p.activeMs / 60e3), running };
  }

  /* ---------------- scheduler: reminders, overdue, daily summary ---------------- */
  async tick(force) {
    const hub = this.hub(), sch = hub.schedule || {}, now = new Date(), hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, day = ymdLocal();
    const state = this.store.readJson('scheduler.json', {}); const due = (k, t) => (force === k) || (t && hm >= t && state[k] !== day);
    const people = this.store.people().filter(p => !p.disabled);
    if (due('reminder', sch.reminderTime)) {
      state.reminder = day;
      for (const p of people) { const d = dueFor(this.store, p.id, day); if (!d.today.length && !d.overdue.length) continue;
        await this.notifier.send('dailyReminder', { title: `Today's migration tasks for ${p.name}`, text: [...d.today.map(e => `${e.label} ${e.waveName}`), ...d.overdue.map(e => `OVERDUE ${e.label} ${e.waveName} (was ${e.date})`)].join('\n'), facts: [['Due today', d.today.length], ['Overdue', d.overdue.length]], url: this.hubUrl() ? `${this.hubUrl()}/#/today` : '' }, [p]).catch(() => { }); }
    }
    if (due('overdue', sch.overdueTime)) {
      state.overdue = day;
      const late = allEvents(this.store, { to: day }).filter(e => e.kind === 'phase' && e.state !== 'done' && e.date <= day);
      for (const e of late) { const w = this.store.wave(e.wave); if (!w) continue;
        await this.notifier.send('overdue', { title: `Not finished: ${e.label} ${e.waveName}`, text: `Planned ${e.date}, status ${e.state}. Assigned to ${this.store.person(e.assignee)?.name || 'nobody'}.`, wave: e.wave, url: this.hubUrl() ? `${this.hubUrl()}/#/wave/${e.wave}/${e.phase}` : '' }, this.audience(w, e.phase, 'hierarchy')).catch(() => { }); }
    }
    if (due('summary', sch.summaryTime)) {
      state.summary = day;
      const managers = people.filter(p => p.role === 'manager' || p.role === 'lead');
      for (const m of managers) {
        const team = this.store.subtree(m.id).filter(x => x !== m.id).map(x => this.store.person(x)).filter(Boolean);
        const acts = this.store.activityFor(team.map(t => t.id), 2000).filter(a => a.at.slice(0, 10) === new Date().toISOString().slice(0, 10));
        const facts = team.map(t => { const mine = acts.filter(a => a.person === t.id); const first = mine.filter(a => a.action === 'signin').pop(); return [t.name, `${first ? 'in ' + new Date(first.at).toLocaleTimeString().slice(0, 5) : 'no sign-in'} · ${mine.filter(a => /^task\.done|phase\.done/.test(a.action)).length} task(s) done · ${this.presenceOf(t.id).activeMinutesToday || 0} min active`]; });
        if (facts.length) await this.notifier.send('dailySummary', { title: `Team summary ${day}`, text: `${team.length} people under ${m.name}.`, facts, url: this.hubUrl() ? `${this.hubUrl()}/#/team` : '' }, [m]).catch(() => { });
      }
    }
    this.store.writeJson('scheduler.json', state);
  }
}

module.exports = { Engine, StopError };
