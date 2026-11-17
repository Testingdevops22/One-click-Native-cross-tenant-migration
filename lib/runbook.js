'use strict';
/* Runbook. Every task leaves evidence (who, when, result, the PowerShell steps used, the last log lines, and any screenshots
   the engineer pasted). Two outputs today:
     - Evidence workbook (.xlsx): one row per task, ready to copy into the client runbook.
     - Evidence pack (.html): the same with screenshots inline; print it to PDF if needed.
   When the client runbook template arrives: put it in config/runbook-template.xlsx and describe where each value goes in
   config/runbook-map.json. fillTemplate() is the single place to change; nothing else in the app depends on the template. */
const fs = require('fs'), path = require('path');
const { writeXlsx } = require('./xlsx');
const { esc } = require('./util');
const { PHASES } = require('./phases');

function rows(w, store) {
  const order = PHASES.flatMap(p => p.tasks.map(t => t.id));
  return (w.evidence || []).slice().sort((a, b) => order.indexOf(a.task) - order.indexOf(b.task)).map(e => ({
    Phase: PHASES.find(p => p.id === e.phase)?.label || e.phase, Step: e.title, Status: e.state, Result: e.summary, 'Performed by': e.byName || store.person(e.by)?.name || e.by,
    'Date (UTC)': e.at.replace('T', ' ').slice(0, 19), 'PowerShell steps': (e.scripts || []).join(', '), Screenshots: (e.shots || []).map(s => s.name).join(', '), 'Log excerpt': (e.log || []).slice(-8).join(' | ') }));
}
function workbook(w, store) {
  const ap = (w.approvals || []).map(a => ({ When: a.at.replace('T', ' ').slice(0, 19), Task: a.task, By: a.byName || a.by, Kind: a.kind, Users: (a.users || []).join('; '), Note: a.note || '' }));
  return writeXlsx([
    { name: 'Runbook evidence', columns: ['Phase', 'Step', 'Status', 'Result', 'Performed by', 'Date (UTC)', 'PowerShell steps', 'Screenshots', 'Log excerpt'], rows: rows(w, store) },
    { name: 'Approvals', columns: ['When', 'Task', 'By', 'Kind', 'Users', 'Note'], rows: ap },
  ]);
}
function htmlPack(w, store) {
  const shots = e => (e.shots || []).map(s => `<figure><img src="evidence/${encodeURIComponent(s.file)}" alt="${esc(s.name)}"><figcaption>${esc(s.name)} · ${esc(s.byName || '')} · ${esc((s.at || '').replace('T', ' ').slice(0, 16))}</figcaption></figure>`).join('');
  const order = PHASES.flatMap(p => p.tasks.map(t => t.id));
  const ev = (w.evidence || []).slice().sort((a, b) => order.indexOf(a.task) - order.indexOf(b.task));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Runbook evidence ${esc(w.name)}</title><style>body{font:13px/1.5 Segoe UI,Arial,sans-serif;color:#14202e;max-width:1100px;margin:24px auto;padding:0 16px}h1{font-size:22px}h2{font-size:16px;margin:24px 0 6px;border-bottom:1px solid #dfe5ec;padding-bottom:4px}.meta{color:#56677d}pre{background:#0f1720;color:#d6e2ef;padding:10px;border-radius:6px;white-space:pre-wrap;font-size:11.5px}img{max-width:100%;border:1px solid #dfe5ec;border-radius:6px}figure{margin:10px 0}figcaption{color:#56677d;font-size:12px}</style></head><body>
<h1>Runbook evidence: ${esc(w.name)}</h1><p class="meta">T-0 ${esc(w.t0 || '')} · ${w.users.length} users · generated ${esc(new Date().toISOString().replace('T', ' ').slice(0, 16))} UTC${w.demo ? ' · DEMO DATA' : ''}</p>
${ev.map(e => `<h2>${esc(PHASES.find(p => p.id === e.phase)?.label || e.phase)} · ${esc(e.title)}</h2><p><b>${esc(e.state)}</b> · ${esc(e.summary)}<br><span class="meta">${esc(e.byName || store.person(e.by)?.name || '')} · ${esc(e.at.replace('T', ' ').slice(0, 19))} UTC · PowerShell: ${esc((e.scripts || []).join(', ') || 'none')}</span></p>${(e.log || []).length ? `<pre>${esc(e.log.join('\n'))}</pre>` : ''}${shots(e)}`).join('\n')}
</body></html>`;
}
function mapStatus(root) {
  const map = path.join(root, 'config', 'runbook-map.json'), tpl = path.join(root, 'config', 'runbook-template.xlsx');
  let m = null; try { m = JSON.parse(fs.readFileSync(map, 'utf8')); } catch { }
  return { template: fs.existsSync(tpl), mapped: !!(m && m.steps && Object.keys(m.steps).length && !m._placeholder), map: m };
}
function fillTemplate(root) { const s = mapStatus(root); if (!s.template || !s.mapped) throw new Error('The runbook template is not configured yet. Add config/runbook-template.xlsx and fill config/runbook-map.json (see the _help in that file). The evidence workbook below has the same content meanwhile.'); throw new Error('Template filling is ready to be wired to your template once its layout is known.'); }

module.exports = { workbook, htmlPack, mapStatus, fillTemplate, rows };
