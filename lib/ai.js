'use strict';
/* AI PM inside the app.
   With an Anthropic API key (env var named in Settings > AI, default ANTHROPIC_API_KEY): Claude answers with the same tools as MCP
   (live waves, calendar, team, reports, docs), scoped to the person asking.
   Without a key: a fast built-in answerer handles the common questions (today, wave status, team, user lookup, rule help)
   and falls back to the best documentation passages. */
const { schema } = require('./tools');
const { INSTRUCTIONS } = require('./mcp');
const { lc, ymdLocal } = require('./util');

const SYSTEM = `You are the AI project manager for a Microsoft 365 cross-tenant migration team (Exchange Online mailboxes and OneDrive, first-party tooling).
${INSTRUCTIONS}
Style: answer in 2-8 short lines or a compact list. Lead with the answer. Use the tools to check live data before answering anything about waves, people, dates or reports; cite docs by file name when you use them. If something needs a person (approval, PowerShell run), say exactly which phase and button.`;

async function askClaude(app, me, history, question) {
  const hub = app.store.hub(), key = process.env[hub.ai?.keyEnv || 'ANTHROPIC_API_KEY'];
  if (!key) return null;
  const tools = app.tools; const msgs = [...history.slice(-10).map(m => ({ role: m.role, content: m.text })), { role: 'user', content: `${question}\n\n(Asked by ${me.name}, ${me.role}, on ${ymdLocal()}.)` }];
  const used = [];
  for (let turn = 0; turn < 6; turn++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: hub.ai?.model || 'claude-sonnet-5-5', max_tokens: 1200, system: SYSTEM, tools: tools.map(t => { const s = schema(t); return { name: s.name, description: s.description, input_schema: s.inputSchema }; }), messages: msgs }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || `AI request failed (${r.status})`);
    msgs.push({ role: 'assistant', content: j.content });
    const calls = j.content.filter(c => c.type === 'tool_use');
    if (!calls.length) return { text: j.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim(), used, engine: 'claude' };
    const results = [];
    for (const c of calls) { used.push(c.name); const t = tools.find(x => x.name === c.name); let out; try { out = await t.run(c.input || {}, me); } catch (e) { out = { error: e.message }; } results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 30000) }); }
    msgs.push({ role: 'user', content: results });
  }
  return { text: 'I ran out of steps for that question. Try asking it in a narrower way.', used, engine: 'claude' };
}

/* ---------------- built-in answerer (no key needed) ---------------- */
function quick(app, me, q) {
  const t = Object.fromEntries(app.tools.map(x => [x.name, x])), Q = lc(q), out = [];
  const run = (name, a = {}) => { try { return t[name].run(a, me); } catch (e) { return { error: e.message }; } };
  const waves = app.store.listWaves(); const w = waves.find(x => Q.includes(lc(x.settings.batch)) || Q.includes(lc(x.name)));
  const email = /[\w.'-]+@[\w.-]+\.\w+/.exec(q)?.[0];
  if (email) { const r = run('find_user', { user: email }); if (Array.isArray(r) && r.length) return { text: r.map(u => `**${u.source}** in ${u.wave}: ${u.excluded ? `excluded (${u.excluded})` : 'valid'}${u.migration ? `, mailbox ${u.migration.status}${u.migration.error ? ' - ' + u.migration.error : ''}` : ''}${u.onedrive ? `, OneDrive route ${u.onedrive.route}${u.onedrive.state ? ' (' + u.onedrive.state + ')' : ''}` : ''}${u.findings.length ? `\n  Findings: ${u.findings.join('; ')}` : ''}`).join('\n'), used: ['find_user'] }; }
  const ph = /\bt-?\s?(14|10|4|3|0)\b/i.exec(q);
  if (ph && /\b(what|does|do|happen|steps?|tasks?)\b/.test(Q) && !w) { const p = run('phase_plan').find(x => x.phase === `T-${ph[1]}`); if (p) return { text: `**${p.phase} ${p.title}** (T-0 ${p.offsetDays >= 0 ? '+' : ''}${p.offsetDays} days)\n${p.tasks.map((t, i) => `${i + 1}. ${t}`).join('\n')}`, used: ['phase_plan'] }; }
  if (/\b(today|due|tomorrow|overdue|my tasks|what.*(do|run))\b/.test(Q) && !w) { const r = run('todays_plan', /\bmy\b|\bi\b/.test(Q) ? { person: me.email } : {}); return { text: r.length ? r.map(e => `${e.overdue ? '⚠ OVERDUE ' : ''}${e.phase} · ${e.wave} · ${e.state} · ${e.assignee}${e.overdue ? ` (planned ${e.date})` : ''}`).join('\n') : 'Nothing due today.', used: ['todays_plan'] }; }
  if (/\b(team|who.*(online|working)|engineers|status of (the )?team)\b/.test(Q)) { const r = run('team_status'); if (r.error) return { text: r.error, used: [] }; return { text: r.map(p => `${p.name}: ${p.status}${p.on ? ` on ${p.on}` : ''}, ${p.activeMinutesToday} min today${p.dueToday.length ? `, due: ${p.dueToday.join(', ')}` : ''}${p.overdue.length ? `, OVERDUE: ${p.overdue.join(', ')}` : ''}`).join('\n'), used: ['team_status'] }; }
  if (w) { const r = run('wave_status', { wave: w.id }); const cur = r.phases.find(p => !['done', 'pending'].includes(p.state)) || r.phases.find(p => p.state === 'pending');
    return { text: `**${r.name}** (T-0 ${r.t0}, batch ${r.batch})\nUsers ${r.kpis.users}: ${r.kpis.valid} valid, ${r.kpis.invalid} invalid${Object.keys(r.kpis.mig).length ? '\nMailboxes: ' + Object.entries(r.kpis.mig).map(([k, v]) => `${v} ${k}`).join(', ') : ''}\nOneDrive: ${r.kpis.odb.native} 1st party, ${r.kpis.odb.quest} Quest\n${r.phases.map(p => `${p.phase} ${p.date}: ${p.state}${p.assignee ? ' (' + p.assignee + ')' : ''}`).join('\n')}${cur ? `\nNext: ${cur.phase} - ${cur.tasks.find(x => !/done|skipped/.test(x.state))?.task || 'review'}` : ''}${r.invalid.length && /invalid|why|fail/.test(Q) ? '\nInvalid:\n' + r.invalid.slice(0, 15).map(i => `- ${i.user}: ${i.reason}`).join('\n') : ''}`, used: ['wave_status'] }; }
  const rule = run('explain_rule', { rule: q.replace(/^(what|why|how).*?(is|does|do|about)\s+/i, '').slice(0, 40) });
  if (Array.isArray(rule) && rule.length && rule.length < 4) return { text: rule.map(r => `**${r.title}** (${r.level})\n${r.why}`).join('\n\n'), used: ['explain_rule'] };
  const d = run('search_docs', { query: q, k: 3 });
  if (Array.isArray(d) && d.length) return { text: `From the docs:\n\n${d.map(x => `**${x.file}${x.heading ? ' › ' + x.heading : ''}**\n${x.text.slice(0, 700)}`).join('\n\n')}`, used: ['search_docs'] };
  return { text: 'I could not find that in the live data or the docs. Ask about a wave (e.g. "MASS040 status"), a user address, "what is due today", "team status", or a rule ("why x500").', used: [] };
}

async function ask(app, me, history, question) {
  try { const r = await askClaude(app, me, history, question); if (r) return r; }
  catch (e) { const q = quick(app, me, question); return { ...q, text: `${q.text}\n\n_(Claude was not reachable: ${e.message}. Built-in answer shown.)_`, engine: 'built-in' }; }
  return { ...quick(app, me, question), engine: 'built-in' };
}

module.exports = { ask };
