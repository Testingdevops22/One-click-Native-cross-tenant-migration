'use strict';
/* Tools shared by the MCP endpoint (Claude Desktop / claude.ai) and the in-app AI PM.
   They read the hub's live data with the caller's role: engineers see waves, their own activity and the docs;
   leads and managers also see the team. Nothing here runs PowerShell or approves a gate: those stay in the app, with a person. */
const { RULES } = require('./rules');
const { PHASES } = require('./phases');
const { allEvents, dueFor } = require('./calendar');
const { lc, ymdLocal, addDays } = require('./util');

function makeTools(app) {
  const { store, engine, docs } = app;
  const findWave = q => { const k = lc(q); const ws = store.listWaves(); return ws.find(w => w.id === q) || ws.find(w => lc(w.name) === k) || ws.find(w => lc(w.name).includes(k) || lc(`${w.settings.batch}-${w.settings.subBatch}-${w.settings.region}`).includes(k)) || null; };
  const findPerson = q => { const k = lc(q); return store.people().find(p => p.id === q || lc(p.email) === k || lc(p.name) === k) || store.people().find(p => lc(p.name).includes(k)) || null; };
  const isLead = me => ['lead', 'manager'].includes(me.role);
  const need = (cond, msg) => { if (!cond) throw new Error(msg); };

  const T = [
    { name: 'whoami', description: 'Who is signed in, their role, lead and manager.', input: {}, run: (a, me) => ({ name: me.name, email: me.email, role: me.role, reportsTo: store.chain(me.id).map(p => `${p.name} (${p.role})`) }) },
    { name: 'list_waves', description: 'All migration waves with T-0 date, owner, current phase states and headline numbers.', input: { include_archived: { type: 'boolean' } },
      run: a => store.listWaves().filter(w => a.include_archived || !w.archived).map(w => { const p = engine.publicWave(w, false); return { id: w.id, name: w.name, demo: !!w.demo, t0: w.t0, owner: store.person(w.owner)?.name, batch: p.names.batch, kpis: p.kpis, phases: p.phases.map(x => `${x.label} ${x.date || ''}: ${x.state}${x.assignee ? ' (' + (store.person(x.assignee)?.name || '') + ')' : ''}`) }; }) },
    { name: 'wave_status', description: 'Full status of one wave: every phase and task, waiting approvals, invalid users with reasons, migration and OneDrive counts. Accepts id, name or batch like MASS040-001-EU.', input: { wave: { type: 'string' } }, required: ['wave'],
      run: a => { const w = findWave(a.wave); need(w, `No wave matches "${a.wave}"`); const p = engine.publicWave(w, true);
        return { id: w.id, name: w.name, t0: w.t0, batch: p.names.batch, kpis: p.kpis,
          phases: p.phases.map(ph => ({ phase: ph.label, date: ph.date, state: ph.state, assignee: store.person(ph.assignee)?.name, tasks: ph.tasks.map(t => ({ task: t.title, state: t.state + (t.wait ? ` (${t.wait})` : ''), summary: t.summary || t.error || '' })) })),
          invalid: w.users.filter(u => u.excluded).slice(0, 60).map(u => ({ user: u.s, reason: u.excluded })), approvals: (w.approvals || []).slice(-10), reports: Object.values(w.reports || {}).map(r => ({ key: r.key, title: r.title, file: r.fileName, rows: r.rows })) }; } },
    { name: 'todays_plan', description: 'What is due on a day (default today): phases per wave and engineer, plus anything overdue. Optional person (name or email) to filter.', input: { date: { type: 'string', description: 'YYYY-MM-DD' }, person: { type: 'string' } },
      run: (a, me) => { const day = a.date || ymdLocal(); const p = a.person ? findPerson(a.person) : null; if (a.person) need(p, `No person matches "${a.person}"`);
        const ev = allEvents(store, { from: addDays(day, -14), to: day }).filter(e => e.kind === 'phase' && (e.date === day || e.state !== 'done') && (!p || e.assignee === p.id));
        return ev.map(e => ({ date: e.date, overdue: e.date < day && e.state !== 'done', phase: e.label, wave: e.waveName, state: e.state, assignee: store.person(e.assignee)?.name || 'unassigned' })); } },
    { name: 'team_status', description: 'Live team view for leads and managers: who is online, working, away or offline, what they are on, active minutes today, tasks due.', input: {},
      run: (a, me) => { need(isLead(me), 'Only leads and managers can see the team view.'); return store.subtree(me.id).filter(x => x !== me.id).map(id => { const p = store.person(id); const pr = engine.presenceOf(id); const d = dueFor(store, id); return { name: p.name, role: p.role, status: pr.status, last: pr.last || null, on: pr.wave ? store.wave(pr.wave)?.name : pr.view || null, activeMinutesToday: pr.activeMinutesToday || 0, dueToday: d.today.map(e => `${e.label} ${e.waveName}`), overdue: d.overdue.map(e => `${e.label} ${e.waveName}`) }; }); } },
    { name: 'recent_activity', description: 'Recent actions (sign-ins, phases run, approvals, task results). Engineers see their own; leads and managers see their team.', input: { person: { type: 'string' }, limit: { type: 'number' } },
      run: (a, me) => { let ids = isLead(me) ? store.subtree(me.id) : [me.id]; if (a.person) { const p = findPerson(a.person); need(p && ids.includes(p.id), 'Not in your team'); ids = [p.id]; } return store.activityFor(ids, Math.min(Number(a.limit) || 40, 200)).map(x => ({ at: x.at, who: store.person(x.person)?.name, action: x.action, text: x.text || x.waveName || '' })); } },
    { name: 'get_report', description: 'Rows from a wave report (e.g. preflight.invalid, t10.inprogress, t4.inprogress, odb.provisioning, cutover, forwarding, delegations.reapply). Optional filter text and column=value filter.', input: { wave: { type: 'string' }, report: { type: 'string' }, filter: { type: 'string' }, where: { type: 'string', description: 'Column=Value' }, limit: { type: 'number' } }, required: ['wave', 'report'],
      run: a => { const w = findWave(a.wave); need(w, `No wave matches "${a.wave}"`); const keys = Object.keys(w.reports || {}); const key = keys.find(k => k === a.report) || keys.find(k => k.endsWith(a.report)) || keys.find(k => lc(w.reports[k].title).includes(lc(a.report)));
        need(key, `No report "${a.report}". Available: ${keys.join(', ')}`); const r = store.report(w, key); let rows = r.rows;
        if (a.where) { const [c, v] = a.where.split('='); rows = rows.filter(x => lc(x[c?.trim()]) === lc(v?.trim())); }
        if (a.filter) rows = rows.filter(x => JSON.stringify(x).toLowerCase().includes(lc(a.filter)));
        return { title: r.title, file: r.fileName, total: r.rows.length, matched: rows.length, columns: r.columns, rows: rows.slice(0, Math.min(Number(a.limit) || 40, 200)) }; } },
    { name: 'find_user', description: 'Find a mailbox user across waves: which wave, pre-flight result and reasons, migration status, OneDrive route, forwarding.', input: { user: { type: 'string' } }, required: ['user'],
      run: a => store.listWaves().flatMap(w => w.users.filter(u => [u.s, u.t, u.sSmtp, u.tSmtp].some(x => lc(x).includes(lc(a.user)))).map(u => ({ wave: w.name, source: u.s, target: u.t, excluded: u.excluded || null, migration: u.mig || null, onedrive: u.odb || null, forwarding: u.fwdCheck || null, findings: (w.findings || []).filter(f => lc(f.user) === lc(u.s)).map(f => `${f.level}: ${f.title} - ${f.msg}`) }))).slice(0, 20) },
    { name: 'explain_rule', description: 'Why a pre-flight rule blocks or warns, and how to fix it. Pass a rule id or words from its title (e.g. "x500", "T2T licence", "ExchangeGuid").', input: { rule: { type: 'string' } }, required: ['rule'],
      run: a => RULES.filter(r => r.id === a.rule || lc(r.title).includes(lc(a.rule)) || lc(r.id).includes(lc(a.rule))).map(r => ({ id: r.id, level: r.level, title: r.title, why: r.why, docs: docs.search(r.title, 2).map(d => `${d.file}: ${d.text.slice(0, 400)}`) })) },
    { name: 'search_docs', description: 'Search the team knowledge base (runbook notes, Microsoft articles, script inventory, how-tos) and return the best passages with file names.', input: { query: { type: 'string' }, k: { type: 'number' } }, required: ['query'],
      run: a => docs.search(a.query, Math.min(Number(a.k) || 5, 10)) },
    { name: 'calendar', description: 'Calendar events between two dates (phases per wave with assignee and state, plus custom events).', input: { from: { type: 'string' }, to: { type: 'string' } },
      run: a => allEvents(store, { from: a.from || ymdLocal(), to: a.to || addDays(ymdLocal(), 21) }).map(e => ({ date: e.date, title: e.kind === 'phase' ? `${e.label} ${e.waveName}` : e.title, state: e.state || '', assignee: store.person(e.assignee)?.name || '' })) },
    { name: 'phase_plan', description: 'What each phase (T-14, T-10, T-4, T-3, T-0) does, task by task, with gates and what runs in parallel.', input: {},
      run: () => PHASES.map(p => ({ phase: p.label, title: p.title, offsetDays: store.hub().phases?.[p.id], tasks: p.tasks.map(t => `${t.title}${t.gate ? ` [${t.gate === 'before' ? 'needs approval' : t.gate === 'after' ? 'review after' : 'hand-off'}]` : ''}${t.parallel ? ' [parallel]' : ''}${t.group ? ` [runs alongside: ${t.group}]` : ''}${t.optional ? ' [optional]' : ''}`) })) },
    { name: 'assign_phase', description: 'Leads and managers: assign a wave phase to an engineer (moves it on their calendar and reminders).', input: { wave: { type: 'string' }, phase: { type: 'string', description: 'T-14, T-10, T-4, T-3 or T-0' }, person: { type: 'string' } }, required: ['wave', 'phase', 'person'],
      run: (a, me) => { need(isLead(me), 'Only leads and managers can assign.'); const w = findWave(a.wave); need(w, 'Wave not found'); const ph = PHASES.find(p => lc(p.label) === lc(a.phase) || p.id === lc(a.phase)); need(ph, 'Phase not found'); const p = findPerson(a.person); need(p, 'Person not found');
        w.assign = { ...(w.assign || {}), [ph.id]: p.id }; store.saveWave(w); store.audit(w, { person: me.id, action: 'assign', phase: ph.id, to: p.id, via: 'ai' }); app.emit({ type: 'wave', wave: w.id }); return { ok: true, wave: w.name, phase: ph.label, assignedTo: p.name }; } },
  ];
  return T;
}

const schema = t => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.input || {}, required: t.required || [], additionalProperties: false } });
module.exports = { makeTools, schema };
