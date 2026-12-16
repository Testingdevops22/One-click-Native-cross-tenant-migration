/* One-Click Migration v2 - single-page app. No framework, no build step.
   Views: Today, Waves, Wave (phase tabs + Users/Reports/Evidence/Settings/Audit), Calendar, Team, Reports, AI PM, Settings.
   Live updates over Server-Sent Events; heartbeat every minute for the team view. */
(() => {
'use strict';
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PH = { t14: 'T-14', t10: 'T-10', t4: 'T-4', t3: 'T-3', t0: 'T-0' };
const PHC = { t14: 'var(--t14)', t10: 'var(--t10)', t4: 'var(--t4)', t3: 'var(--t3)', t0: 'var(--t0)' };
const S = { route: [], wave: null, waveTab: null, term: { task: null, text: '' }, unread: 0, devicecode: null, chat: [], calMonth: null, calMine: false, teamSel: null, usersFilter: 'all', usersQ: '' };

/* ---------------- helpers ---------------- */
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-OC': '1' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) { const e = new Error((j && j.error) || `HTTP ${r.status}`); e.status = r.status; e.body = j; throw e; }
  return j;
}
const GET = p => api('GET', p), POST = (p, b = {}) => api('POST', p, b), PUT = (p, b) => api('PUT', p, b), DEL = p => api('DELETE', p);
function toast(msg, kind = '') { const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg; $('#toasts').append(t); setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 3800); }
const fail = e => { console.error(e); toast(e.message || String(e), 'bad'); };
function modal(html, { wide } = {}) { $('#modalCard').className = `modal-card${wide ? ' wide' : ''}`; $('#modalCard').innerHTML = html; $('#modal').classList.remove('hidden'); setTimeout(() => $('#modalCard [autofocus]')?.focus(), 30); }
function closeModal() { $('#modal').classList.add('hidden'); $('#modalCard').innerHTML = ''; }
const initials = n => String(n || '?').split(/[\s.@]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('');
const hue = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const avatar = (p, pres, lg) => `<span class="avatar${lg ? ' lg' : ''}" style="background:hsl(${hue(p?.id || p?.name)} 55% 45%)" title="${esc(p?.name)}">${esc(initials(p?.name))}${pres ? `<i class="pd ${esc(pres)}"></i>` : ''}</span>`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); const x = new Date(y, m - 1, d + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const dayDiff = (a, b) => { const p = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }; return Math.round((p(b) - p(a)) / 864e5); };
const fmtDate = ymd => { if (!ymd) return '-'; const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); };
const fmtTime = iso => iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
const fmtWhen = iso => { if (!iso) return ''; const d = new Date(iso), s = (Date.now() - d) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (d.toDateString() === new Date().toDateString()) return fmtTime(iso); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + fmtTime(iso); };
const isLead = () => ['lead', 'manager'].includes(S.me?.role);
const person = id => (S.people || []).find(p => p.id === id);
const pill = (state, text) => `<span class="pill ${esc(state)}">${esc(text || state)}</span>`;
const fmtMin = m => !m ? '0 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
function pimChip(w) {
  const all = [...(w.pim?.source || []), ...(w.pim?.target || [])], act = all.filter(r => r.state === 'active');
  const soon = act.filter(r => r.minutesLeft && r.minutesLeft < 30);
  return `<button class="sess" data-act="pim" title="PIM roles: what is active, until when, and which steps used them"><span class="dot" style="background:${soon.length ? '#e0a020' : act.length ? 'var(--ok)' : 'var(--faint, #99a)'}"></span>PIM: <b>${act.length ? `${act.length} active` : 'none active'}</b>${soon.length ? ` · ${soon.length} ending soon` : ''}</button>`;
}
function pimTable(w, side) {
  const rows = w.pim?.[side] || [];
  const st = r => r.state === 'active' ? pill('ok', 'Active') : r.state === 'expired' ? pill('idle', 'Ended') : r.state === 'eligible' ? pill('idle', 'Eligible') : /pending/.test(r.state) ? pill('warn', 'Waiting for approver') : /needs/.test(r.state) ? pill('warn', r.state.replace('needs-', 'Needs ')) : /not-eligible|failed/.test(r.state) ? pill('failed', r.state) : pill('idle', r.state);
  return `<div class="tbl-wrap"><table class="tbl dense"><tr><th>Role</th><th>Used for</th><th>Status</th><th>Activated</th><th>Ends</th><th class="num">Active for</th><th class="num">Left</th><th>Steps run under it</th></tr>
  ${rows.length ? rows.map(r => `<tr><td><b>${esc(r.role)}</b>${r.planned ? '' : ' <span class="faint small">(not in wave list)</span>'}</td><td class="small muted">${esc(r.use || '-')}</td><td>${st(r)}${r.message ? `<div class="small faint" title="${esc(r.message)}">${esc(r.message.slice(0, 80))}</div>` : ''}</td><td class="small">${r.activatedAt ? `${fmtDate(r.activatedAt.slice(0, 10))} ${fmtTime(r.activatedAt)}` : '-'}${r.by ? `<div class="faint small">${esc(r.by)}</div>` : ''}</td><td class="small">${r.until ? `${fmtDate(r.until.slice(0, 10))} ${fmtTime(r.until)}` : (r.state === 'active' ? 'permanent' : '-')}</td><td class="num">${r.minutesActive ? fmtMin(r.minutesActive) : '-'}</td><td class="num" ${r.minutesLeft && r.minutesLeft < 30 ? 'style="color:var(--bad);font-weight:600"' : ''}>${r.state === 'active' ? fmtMin(r.minutesLeft) : '-'}</td><td class="small">${r.uses.length ? r.uses.map(u => `<div>${esc(u.title)} <span class="faint">${fmtTime(u.first)}${u.last !== u.first ? '–' + fmtTime(u.last) : ''} · ${u.n}×</span></div>`).join('') : '<span class="faint">-</span>'}</td></tr>`).join('') : '<tr><td colspan="8" class="muted">No roles listed. Add them in wave Settings > PIM roles, or press Refresh to read what this account has.</td></tr>'}</table></div>`;
}
function pimModal() {
  const w = S.wave, h = (w.pim?.history || []).slice(0, 25);
  modal(`<h2>PIM roles</h2><p class="small muted">PIM never blocks a step: every step connects Exchange or SharePoint on its own. This panel records which role was active, when, for how long, and which steps ran under it. Uses your Microsoft sign-in for each tenant (Sessions bar).</p>
  ${['source', 'target'].map(side => `<div class="row" style="margin:16px 0 6px"><h3 class="grow">${side === 'source' ? 'Source' : 'Target'} tenant</h3>${w.canEdit ? `<button class="btn sm" data-act="pim-run" data-side="${side}" data-mode="refresh">Refresh</button> <button class="btn sm primary" data-act="pim-run" data-side="${side}" data-mode="activate">Activate listed roles (${w.settings.pim?.hours || 8} h)</button>` : ''}</div>${pimTable(w, side)}`).join('')}
  <h3 style="margin:18px 0 6px">History</h3>${h.length ? `<div class="tbl-wrap"><table class="tbl dense"><tr><th>When</th><th>Tenant</th><th>Role</th><th>Event</th><th>By</th><th>Note</th></tr>${h.map(e => `<tr><td class="small">${fmtDate(e.at.slice(0, 10))} ${fmtTime(e.at)}</td><td>${esc(e.side)}</td><td>${esc(e.role)}</td><td>${esc(e.event)}</td><td class="small">${esc(e.by || '')}</td><td class="small muted">${esc(String(e.note || '').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, x => `${fmtDate(x.slice(0, 10))} ${fmtTime(x)}`))}</td></tr>`).join('')}</table></div>` : '<p class="muted small">Nothing yet.</p>'}
  <div class="row" style="margin-top:16px"><span class="grow"></span><button class="btn" data-act="close">Close</button></div>`, { wide: true });
}
const STATE_TXT = { idle: 'Not started', pending: 'Not started', running: 'Running', waiting: 'Waiting', done: 'Done', failed: 'Failed', skipped: 'Skipped', partial: 'In progress' };
const WAIT_TXT = { approval: 'needs approval', review: 'review, then continue', handoff: 'confirm when the team script is done', ack: 'acknowledge warnings', attention: 'needs you (see summary)' };
const I = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 12h16M12 4v16" opacity=".0"/><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><circle cx="12" cy="14.5" r="1.8" fill="currentColor"/></svg>',
  waves: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="6" width="7" height="12" rx="2"/><rect x="14" y="6" width="7" height="12" rx="2"/><path d="M10 12h4"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4M7.5 13h2M11 13h2M14.5 13h2M7.5 16.5h2M11 16.5h2"/></svg>',
  team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="6.5" r="2.5"/><circle cx="5.5" cy="17.5" r="2.5"/><circle cx="18.5" cy="17.5" r="2.5"/><path d="M12 9v3M12 12H5.5v3M12 12h6.5v3"/></svg>',
  reports: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  ai: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l1.8 4.6L18.5 9.4l-4.7 1.8L12 16l-1.8-4.8L5.5 9.4l4.7-1.8z"/><path d="M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5v14l12-7z"/></svg>', stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/></svg>', up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V5m0 0L8 9m4-4l4 4M5 20h14"/></svg>',
  code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>', cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12l16-8-6 16-3-7z"/></svg>', ms: '<svg viewBox="0 0 21 21" width="18" height="18"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>',
};
const logo = '<svg viewBox="0 0 32 32" width="28" height="28"><rect x="2" y="8" width="12" height="16" rx="3" fill="var(--src)"/><rect x="18" y="8" width="12" height="16" rx="3" fill="var(--tgt)"/><path d="M13 16h7" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg>';

/* ---------------- charts (SVG, no library) ---------------- */
const PAL = ['#2f6fd6', '#1e9e76', '#d0601f', '#b8336a', '#7c5cd6', '#b7860b', '#0e8f80', '#5d6b80', '#c2410c', '#4f5fd6'];
const SEM = { valid: '#1e9e76', ok: '#1e9e76', success: '#1e9e76', synced: '#1e9e76', completed: '#157a46', confirmed: '#1e9e76', invalid: '#b3261e', failed: '#b3261e', mismatch: '#b3261e', 'not confirmed': '#b3261e', other: '#b3261e', syncing: '#2f6fd6', needsapproval: '#b7860b', skipped: '#8794a6', '1st party (native)': '#2f6fd6', '3rd party (quest)': '#7c5cd6', 'no source onedrive': '#8794a6', queued: '#8794a6', inprogress: '#2f6fd6' };
const colorOf = (k, i) => SEM[String(k).toLowerCase()] || PAL[i % PAL.length];
function donut(data, size = 132) {
  const ent = Object.entries(data).filter(([, v]) => v > 0), tot = ent.reduce((a, [, v]) => a + v, 0) || 1; let a0 = -Math.PI / 2; const r = size / 2 - 8, c = size / 2;
  const arcs = ent.map(([k, v], i) => { const a1 = a0 + (v / tot) * Math.PI * 2; const large = a1 - a0 > Math.PI ? 1 : 0; const p = ent.length === 1 ? `M ${c} ${c - r} A ${r} ${r} 0 1 1 ${c - 0.01} ${c - r}` : `M ${c + r * Math.cos(a0)} ${c + r * Math.sin(a0)} A ${r} ${r} 0 ${large} 1 ${c + r * Math.cos(a1)} ${c + r * Math.sin(a1)}`; a0 = a1; return `<path d="${p}" fill="none" stroke="${colorOf(k, i)}" stroke-width="16"><title>${esc(k)}: ${v}</title></path>`; }).join('');
  return `<div class="chart"><svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Chart">${arcs || `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--line)" stroke-width="16"/>`}<text x="${c}" y="${c - 2}" text-anchor="middle" font-size="22" font-weight="700" fill="var(--ink)">${tot === 1 && !ent.length ? 0 : ent.reduce((a, [, v]) => a + v, 0)}</text><text x="${c}" y="${c + 16}" text-anchor="middle" font-size="11" fill="var(--muted)">total</text></svg><div class="legend">${ent.map(([k, v], i) => `<span><i style="background:${colorOf(k, i)}"></i>${esc(k)} <b>${v}</b> <span class="faint">${Math.round(v / tot * 100)}%</span></span>`).join('')}</div></div>`;
}
function hbars(data) { const ent = Object.entries(data).sort((a, b) => b[1] - a[1]), max = Math.max(1, ...ent.map(e => e[1])); return `<div class="hbar">${ent.map(([k, v], i) => `<span class="ell" title="${esc(k)}">${esc(k)}</span><span class="tr"><i style="width:${(v / max * 100).toFixed(1)}%;background:${colorOf(k, i)}"></i></span><span class="nv">${v}</span>`).join('') || '<span class="muted">No data</span>'}</div>`; }
function countBy(rows, col) { const o = {}; for (const r of rows) { const k = String(r[col] ?? '') || '(blank)'; o[k] = (o[k] || 0) + 1; } return o; }

/* ---------------- boot / login ---------------- */
async function boot() {
  try { const r = await GET('/api/me'); Object.assign(S, r); }
  catch (e) { if (e.status === 401) return renderLogin(e.body || {}); return fail(e); }
  S.people = (await GET('/api/team').catch(() => [])) || [];
  renderShell(); connectEvents(); heartbeat(); setInterval(heartbeat, 60e3); document.addEventListener('visibilitychange', heartbeat);
  window.addEventListener('hashchange', route); route();
}
function renderLogin(info) {
  const people = info.demoPeople || [];
  $('#root').innerHTML = `<div class="login"><div class="card login-card"><div class="row" style="margin-bottom:18px">${logo}<div><h1>One-Click Migration</h1><div class="muted">${esc(info.org || '')} · cross-tenant mailbox and OneDrive waves</div></div></div>
  ${info.mode === 'entra' ? `<a class="btn primary ms-btn" href="/auth/login">${I.ms} Sign in with Microsoft</a><p class="small muted" style="margin-top:14px">Use your work account. Your sign-in, sign-out and the tasks you run are recorded and visible to your lead and manager.</p>`
    : `<div class="callout warn" style="margin-bottom:12px"><b>Demo hub.</b> Pick a person to see the app as them. In production this is a "Sign in with Microsoft" button (Entra ID).</div>
    ${['manager', 'lead', 'engineer'].map(role => `<div class="role" style="margin-top:12px">${role}s</div><div class="pick">${people.filter(p => p.role === role).map(p => `<button data-act="demo-login" data-id="${esc(p.id)}">${avatar(p)}<span><b>${esc(p.name)}</b><br><span class="small muted">${esc(p.title || p.role)}</span></span></button>`).join('')}</div>`).join('')}`}
  </div></div>`;
}

/* ---------------- shell ---------------- */
function renderShell() {
  const nav = [['today', 'Today', I.today], ['waves', 'Waves', I.waves], ['calendar', 'Calendar', I.cal], ...(isLead() ? [['team', 'Team', I.team]] : [['team', 'My activity', I.team]]), ['reports', 'Reports', I.reports], ['ai', 'AI PM', I.ai], ...(isLead() ? [['settings', 'Settings', I.settings]] : [])];
  $('#root').innerHTML = `<div class="shell"><aside class="rail"><div class="brand">${logo}<div>One-Click Migration<small>${esc(S.org)}${S.live ? ' · <span class="demo-flag" style="background:#d6f5e3;color:#11643a">LIVE</span>' : S.mode === 'demo' ? ' · <span class="demo-flag">DEMO</span>' : ''}</small></div></div>
    ${nav.map(([k, t, ic]) => `<a class="nav" href="#/${k}" data-nav="${k}">${ic}<span>${t}</span></a>`).join('')}
    <div class="rail-foot">${avatar(S.me)} <b style="margin-left:6px">${esc(S.me.name)}</b><div class="role" style="margin-top:4px">${esc(S.me.role)}${S.chain?.length ? ` · reports to ${esc(S.chain[0].name)}` : ''}</div><div class="small faint" style="margin-top:6px">Your activity on this hub is visible to your lead and manager.</div></div></aside>
    <div class="main"><header class="top"><div class="crumbs" id="crumbs"></div><div class="right row gap-s">
      <button class="iconbtn" data-act="theme" title="Light / dark">${I.moon}</button>
      <div style="position:relative"><button class="iconbtn" data-act="bell" title="Alerts">${I.bell}<span class="badge hidden" id="bellN"></span></button><div id="bellDrop"></div></div>
      <button class="me" data-act="menu">${avatar(S.me, 'online')}<span>${esc(S.me.name.split(' ')[0])}</span></button><div id="meDrop" style="position:relative"></div></div></header>
    <div class="content" id="view"></div></div></div>`;
}
function crumbs(html) { $('#crumbs').innerHTML = html; }
function setNav(k) { $$('.nav').forEach(n => n.classList.toggle('on', n.dataset.nav === k)); }

/* ---------------- router ---------------- */
async function route() {
  const parts = (location.hash.replace(/^#\/?/, '') || 'today').split('/'); S.route = parts;
  const [v, a, b, c] = parts; setNav(v === 'wave' ? 'waves' : v);
  try {
    if (v === 'today') await viewToday(); else if (v === 'waves') await viewWaves(); else if (v === 'wave') await viewWave(a, b, c);
    else if (v === 'calendar') await viewCalendar(); else if (v === 'team') await viewTeam(); else if (v === 'reports') await viewReports();
    else if (v === 'ai') await viewAI(); else if (v === 'settings') await viewSettings(); else location.hash = '#/today';
  } catch (e) { fail(e); $('#view').innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
  heartbeat();
}

/* ---------------- TODAY ---------------- */
async function viewToday() {
  crumbs('<b>Today</b>');
  const h = await GET('/api/home'); S.home = h;
  const d = new Date(), greet = d.getHours() < 12 ? 'Good morning' : d.getHours() < 17 ? 'Good afternoon' : 'Good evening';
  const phasesToday = h.todayAll.length, labels = [...new Set(h.todayAll.map(e => e.label))];
  const mine = [...h.mine.overdue.map(e => ({ ...e, late: true })), ...h.mine.today];
  const kp = h.waves.reduce((a, w) => { a.users += w.kpis.users; a.invalid += w.kpis.invalid; a.synced += (w.kpis.mig.Synced || 0) + (w.kpis.mig.Completed || 0); a.failed += w.kpis.mig.Failed || 0; return a; }, { users: 0, invalid: 0, synced: 0, failed: 0 });
  $('#view').innerHTML = `
  <div class="row" style="align-items:flex-end"><div><h1>${greet}, ${esc(S.me.name.split(' ')[0])}</h1><div class="muted">${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div></div>
    <div class="right">${phasesToday ? `<span class="callout ${phasesToday > 2 ? 'warn' : ''}"><b>${phasesToday} phase${phasesToday > 1 ? 's' : ''} today</b> across ${new Set(h.todayAll.map(e => e.wave)).size} wave(s): ${labels.map(l => `<span class="ph ${Object.keys(PH).find(k => PH[k] === l)}">${l}</span>`).join(' ')}</span>` : '<span class="muted">No phases planned today</span>'}</div></div>
  <div class="grid g4" style="margin-top:18px">
    <div class="card kpi"><div class="l">Waves in flight</div><div class="v">${h.waves.length}</div></div>
    <div class="card kpi"><div class="l">Users in those waves</div><div class="v">${kp.users}</div></div>
    <div class="card kpi"><div class="l">Synced or completed</div><div class="v" style="color:var(--ok)">${kp.synced}</div></div>
    <div class="card kpi"><div class="l">Invalid / failed</div><div class="v" style="color:var(--bad)">${kp.invalid} / ${kp.failed}</div></div></div>
  <div class="grid g-main" style="margin-top:16px">
    <div class="col gap-l">
      <div class="card"><div class="card-h"><h2>My work</h2><span class="muted small">${mine.length ? `${mine.length} item(s)` : ''}</span><a class="right small" href="#/calendar">Calendar</a></div>
        ${mine.length ? mine.map(e => evRow(e, true)).join('') : '<div class="empty">Nothing assigned to you today.</div>'}</div>
      <div class="card"><div class="card-h"><h2>Today across the team</h2></div>
        ${h.todayAll.length ? h.todayAll.map(e => evRow(e)).join('') : '<div class="empty">No phases planned today.</div>'}</div>
      <div class="section-t"><h2>Waves</h2><a class="right small" href="#/waves">All waves</a></div>
      <div class="grid g2">${h.waves.map(waveCard).join('') || '<div class="empty card">No waves yet.</div>'}</div>
    </div>
    <div class="col gap-l">
      ${isLead() ? `<div class="card"><div class="card-h"><h2>Team now</h2><a class="right small" href="#/team">Open team</a></div><div class="card-b col gap-s">${h.team.map(p => `<div class="row" style="gap:10px">${avatar(p, p.presence.status)}<div class="grow"><b>${esc(p.name)}</b><div class="small muted">${esc(presenceText(p.presence))}</div></div><span class="small faint">${p.presence.activeMinutesToday || 0} min</span></div>`).join('') || '<span class="muted">Nobody in your team yet.</span>'}</div></div>` : ''}
      <div class="card"><div class="card-h"><h2>${isLead() ? 'Team activity' : 'My activity'}</h2></div><div class="card-b">${feed(h.activity)}</div></div>
    </div></div>`;
}
function evRow(e, mineView) {
  const p = person(e.assignee); const late = e.late || (e.date < today() && e.state !== 'done');
  return `<a class="task evrow ${e.state === 'done' ? 'done' : late ? 'failed' : e.state === 'running' ? 'running' : e.state === 'waiting' ? 'waiting' : ''}" href="#/wave/${e.wave}/${e.phase}" style="text-decoration:none;color:inherit"><span class="ph ${e.phase}" style="min-width:44px">${esc(e.label)}</span>
    <div class="row"><div class="grow"><div class="tt">${esc(e.waveName)} ${e.demo ? '<span class="demo-flag">DEMO</span>' : ''}</div><div class="ds">${esc(e.title)}${late ? ` · <b style="color:var(--bad)">overdue since ${fmtDate(e.date)}</b>` : ''}</div></div>
    ${!mineView && p ? `<span class="row gap-s small">${avatar(p)}${esc(p.name)}</span>` : ''}${pill(e.state === 'pending' ? 'idle' : e.state, STATE_TXT[e.state])}</div></a>`;
}
function presenceText(pr) { if (!pr) return 'offline'; const w = pr.wave && (S.home?.waves || []).find(x => x.id === pr.wave); return `${pr.status}${pr.running ? ' · running a phase' : ''}${w ? ` · on ${w.name}` : pr.view ? ` · ${pr.view}` : ''}${pr.last && pr.status !== 'working' && pr.status !== 'online' ? ` · seen ${fmtWhen(pr.last)}` : ''}`; }
function feed(list) { return list.length ? `<div class="feed">${list.map(a => `<div class="it"><span class="tm">${fmtTime(a.at)}</span><span>${a.person ? `<b>${esc(person(a.person)?.name || a.name || '')}</b> ` : ''}${esc(a.text || a.action)}</span></div>`).join('')}</div>` : '<div class="muted small">No activity yet today.</div>'; }
function timeline(w, tab) {
  const td = today();
  return `<div class="tl">${w.phases.map(p => `<a class="st ${p.state}${p.date === td ? ' today' : ''}" href="#/wave/${w.id}/${p.id}" style="color:inherit;text-decoration:none" title="${esc(p.title)}: ${esc(STATE_TXT[p.state])}"><div class="nd">${p.state === 'done' ? '✓' : p.state === 'failed' ? '!' : ''}</div><div class="lbl" style="${tab === p.id ? 'color:var(--brand)' : ''}">${p.label}</div><div class="small">${p.date ? fmtDate(p.date).replace(/^\w+,? /, '') : '-'}</div></a>`).join('')}</div>`;
}
function waveCard(w) {
  const k = w.kpis, mig = k.mig, inc = k.valid || 1, td = today(), dleft = w.t0 ? dayDiff(td, w.t0) : null;
  const seg = [['Completed', mig.Completed || 0, '#157a46'], ['Synced', mig.Synced || 0, '#1e9e76'], ['Syncing', (mig.Syncing || 0) + (mig.InProgress || 0) + (mig.Queued || 0), '#2f6fd6'], ['NeedsApproval', mig.NeedsApproval || 0, '#b7860b'], ['Failed', mig.Failed || 0, '#b3261e']];
  return `<div class="card wcard" data-act="open-wave" data-id="${w.id}"><div class="row"><div class="grow"><div class="nm">${esc(w.name)} ${w.demo ? '<span class="demo-flag">DEMO</span>' : ''}</div><div class="small muted">T-0 ${fmtDate(w.t0)}${w.window?.timeUtc ? ` <b>${esc(w.window.timeUtc)} UTC</b>` : ''}${dleft != null ? ` · ${dleft > 0 ? `in ${dleft} day(s)` : dleft === 0 ? '<b style="color:var(--t0)">today</b>' : `${-dleft} day(s) ago`}` : ''} · ${esc(person(w.owner)?.name || '')}</div></div>${w.running ? pill('running', 'Running') : ''}</div>
    ${timeline(w)}
    <div class="row small muted" style="margin-top:8px;gap:14px"><span><b style="color:var(--ink)">${k.users}</b> users</span><span><b style="color:var(--ok)">${k.valid}</b> valid</span><span><b style="color:var(--bad)">${k.invalid}</b> invalid</span>${k.odb.native + k.odb.quest ? `<span>OneDrive ${k.odb.native} native · ${k.odb.quest} Quest</span>` : ''}</div>
    ${Object.keys(mig).length ? `<div class="bars" title="${seg.filter(s => s[1]).map(s => `${s[0]} ${s[1]}`).join(', ')}">${seg.map(s => s[1] ? `<i style="width:${s[1] / inc * 100}%;background:${s[2]}"></i>` : '').join('')}</div>` : ''}</div>`;
}

/* ---------------- WAVES ---------------- */
async function viewWaves() {
  crumbs('<b>Waves</b>');
  const ws = await GET('/api/waves');
  $('#view').innerHTML = `<div class="row"><h1>Waves</h1><span class="muted">${ws.length} wave(s)</span>${isLead() ? `<span class="right row gap-s"><button class="btn" data-act="import-master">${I.up} Import batch list</button><button class="btn primary" data-act="new-wave">+ New wave</button></span>` : ''}</div>
  ${isLead() ? `<p class="small muted" style="margin-top:6px">Import the client batch list (CSV or Excel, e.g. CLIENT-MASS046-1st.csv): it is split into sub-batches by migration window (250 each, up to 300 for the last), one wave per sub-batch, with its cutover window.</p>` : ''}
  <div class="grid g2" style="margin-top:16px">${ws.filter(w => !w.archived).map(waveCard).join('') || '<div class="card empty">No waves yet. A lead creates one with its batch, region and T-0 date.</div>'}</div>
  ${ws.some(w => w.archived) ? `<div class="section-t"><h2>Archived</h2></div><div class="grid g2">${ws.filter(w => w.archived).map(waveCard).join('')}</div>` : ''}`;
}
function newWaveModal() {
  const eng = (S.people || []).filter(p => !p.disabled);
  const opts = sel => `<option value="">(owner)</option>${eng.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)} (${p.role})</option>`).join('')}`;
  modal(`<div class="modal-h"><h2>New wave</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b"><form id="nw" class="form">
    <label class="field"><span>Batch</span><input name="batch" placeholder="MASS042" required autofocus></label><label class="field"><span>Sub-batch</span><input name="subBatch" value="001"></label>
    <label class="field"><span>Region</span><select name="region"><option>INDIA</option><option>EU</option><option>AMERICAS</option><option>APAC</option><option>GLOBAL</option></select></label>
    <label class="field"><span>T-0 (cutover date)</span><input type="date" name="t0" value="${addDays(today(), 14)}" required></label>
    <label class="field"><span>Owner (lead)</span><select name="owner">${eng.filter(p => p.role !== 'engineer').map(p => `<option value="${p.id}" ${p.id === S.me.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Name (optional)</span><input name="name" placeholder="MASS042-001 INDIA"></label>
    ${Object.entries(PH).map(([k, l]) => `<label class="field"><span>${l} engineer</span><select name="a_${k}">${opts('')}</select></label>`).join('')}
    ${S.mode === 'demo' ? `<label class="check"><input type="checkbox" name="demo" ${S.live ? '' : 'checked'}> Demo wave (simulated, 40 sample users)</label>` : ''}
  </form><p class="small muted">Phase dates follow from T-0 (Settings > Phases). Tenants and PIM roles come from the hub defaults; change them on the wave's Settings tab.</p></div>
  <div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="create-wave">Create wave</button></div>`);
}

/* ---------------- WAVE ---------------- */
async function loadWave(id) { S.wave = await GET(`/api/waves/${id}`); return S.wave; }
async function viewWave(id, tab, sub) {
  const w = await loadWave(id); const td = today();
  if (!tab) { const cur = w.phases.find(p => p.date === td) || w.phases.find(p => !['done'].includes(p.state)) || w.phases[0]; tab = cur.id; history.replaceState(null, '', `#/wave/${id}/${tab}`); S.route = ['wave', id, tab]; }
  S.waveTab = tab;
  crumbs(`<a href="#/waves">Waves</a> <span>/</span> <b>${esc(w.name)}</b>`);
  const tabs = [...w.phases.map(p => [p.id, `<span class="ph ${p.id}">${p.label}</span><span class="d">${p.date ? fmtDate(p.date) : ''}</span>${p.state !== 'pending' ? `<span class="dot" style="background:${p.state === 'done' ? 'var(--ok)' : p.state === 'failed' ? 'var(--bad)' : p.state === 'waiting' ? '#e0a020' : 'var(--run)'}"></span>` : ''}`]), ['users', `Users <span class="d">${w.users.length}</span>`], ['mapping', `Mapping files <span class="d">${w.reports.filter(r => r.category === 'mapping').length}</span>`], ['reports', `Reports <span class="d">${w.reports.filter(r => r.category !== 'mapping').length}</span>`], ['evidence', 'Runbook evidence'], ['settings', 'Settings'], ['audit', 'Audit']];
  const dc = S.devicecode;
  $('#view').innerHTML = `
  <div class="card pad"><div class="row" style="align-items:flex-start"><div class="grow"><div class="row"><h1>${esc(w.name)}</h1>${w.demo ? '<span class="demo-flag">DEMO</span>' : ''}${w.running ? pill('running', 'Running') : ''}</div>
    <div class="muted small" style="margin-top:4px">Batch <span class="mono">${esc(w.names.batch)}</span> · T-0 <b>${fmtDate(w.t0)}</b>${w.window ? ` · cutover <b>${esc(w.window.timeUtc || '')} UTC</b> <span class="faint">(${esc(w.window.label)})</span>` : ''} · owner ${esc(person(w.owner)?.name || '-')} · ${w.kpis.users} users (${w.kpis.valid} valid, ${w.kpis.invalid} invalid)</div></div>
    <div class="sessbar">${['source', 'target'].map(s => { const a = w.sessions?.[s]?.account; return `<button class="sess" data-act="signin" data-side="${s}" title="${a ? 'Signed in' : 'Sign in to the ' + s + ' tenant'}"><span class="dot ${a ? 'on' : ''} ${s === 'source' ? 'src' : 'tgt'}"></span>${s === 'source' ? 'Source' : 'Target'}: ${a ? esc(a) : '<b>sign in</b>'}${w.demo ? '' : ` <span class="svc ${w.sessions?.[s]?.connected?.exo ? 'on' : ''}" title="Exchange Online ${w.sessions?.[s]?.connected?.exo ? 'connected' : 'not connected yet: steps connect it when they need it'}">EXO</span><span class="svc ${w.sessions?.[s + '-spo']?.connected?.spo ? 'on' : ''}" title="SharePoint Online ${w.sessions?.[s + '-spo']?.connected?.spo ? 'connected' : 'not connected yet: OneDrive steps connect it when they need it'}">SPO</span>`}</button>`; }).join('')}${pimChip(w)}${w.demo ? '' : w.sessions?._agent?.online ? `<button class="sess" data-act="connect-vm" title="Your PowerShell steps run on your own VM through the sub-hub agent"><span class="dot on"></span>Runs on your VM: <b>${esc(w.sessions._agent.host || 'connected')}</b></button>` : `<button class="sess" data-act="connect-vm" title="Run your steps on your own client VM"><span class="dot"></span>Runs on the hub · <b>Connect my VM</b></button>`}</div></div>
    ${timeline(w, tab)}</div>
  ${dc ? `<div class="banner" style="margin-top:14px">Sign in to <b>${esc(S.connecting?.[dc.session] || 'Microsoft')}</b> in the <b>${esc(String(dc.session).replace(/-spo$/, ''))}</b> tenant: open <a href="${esc(dc.url)}" target="_blank" rel="noopener">${esc(dc.url)}</a> and enter <span class="code">${esc(dc.code)}</span><button class="btn sm right" data-act="dc-close">Done</button></div>` : ''}
  <div class="tabs">${tabs.map(([k, t]) => `<a class="tab ${k === tab ? 'on' : ''}" href="#/wave/${w.id}/${k}">${t}</a>`).join('')}</div>
  <div id="wbody"></div>`;
  const P = w.phases.find(p => p.id === tab);
  if (P) renderPhase(w, P); else if (tab === 'users') renderUsers(w); else if (tab === 'reports') renderWaveReports(w, sub); else if (tab === 'mapping') renderWaveReports(w, sub, true); else if (tab === 'evidence') renderEvidence(w); else if (tab === 'settings') renderWaveSettings(w); else if (tab === 'audit') renderAudit(w);
}

function renderPhase(w, P) {
  const assignee = person(P.assignee), td = today(), canRun = w.users.length > 0;
  const groups = []; for (const t of P.tasks) { const g = groups[groups.length - 1]; if (t.group && g && g.group === t.group) g.tasks.push(t); else groups.push({ group: t.group, tasks: [t] }); }
  const reps = w.reports.filter(r => r.phase === P.id && r.category !== 'mapping'), maps = w.reports.filter(r => r.phase === P.id && r.category === 'mapping');
  const firstActive = P.tasks.find(t => t.state === 'running') || P.tasks.find(t => t.state === 'waiting') || P.tasks.find(t => t.state === 'failed') || [...P.tasks].reverse().find(t => t.state === 'done') || P.tasks[0];
  if (!S.term.task || !P.tasks.some(t => t.id === S.term.task)) S.term.task = firstActive.id;
  $('#wbody').innerHTML = `<div class="grid g-main">
   <div class="col gap-l"><div class="card"><div class="phase-head" style="border-left-color:${PHC[P.id]}">
      <div class="grow"><div class="row"><span class="ph ${P.id}">${P.label}</span><h2>${esc(P.title)}</h2>${pill(P.state === 'pending' ? 'idle' : P.state, STATE_TXT[P.state])}</div>
        <div class="small muted" style="margin-top:4px">${fmtDate(P.date)}${P.date && P.date < td && P.state !== 'done' ? ' · <b style="color:var(--bad)">overdue</b>' : P.date === td ? ' · <b>today</b>' : ''}${P.team ? ` · owner ${esc(P.team)}` : ''}${P.fromSchedule ? ' · date from the client schedule' : ''} · ${esc(P.desc)}</div>${w.schedule && P.id === 't0' ? `<div class="small muted">Client schedule${w.schedule.status ? `: <b>${esc(w.schedule.status)}</b>` : ''}${w.schedule.notes ? ` · ${esc(w.schedule.notes)}` : ''}${Object.keys(w.milestones || {}).length ? ` · ${Object.entries(w.milestones).map(([k, v]) => `${k.toUpperCase().replace('T', 'T-')} ${fmtDate(v)}`).join(', ')}` : ''}</div>` : ''}</div>
      <div class="row gap-s">
        ${isLead() ? `<select class="in" style="width:auto" data-act="assign" data-phase="${P.id}" title="Assigned engineer"><option value="">Assign…</option>${(S.people || []).map(p => `<option value="${p.id}" ${p.id === P.assignee ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : assignee ? `<span class="row gap-s small">${avatar(assignee)}${esc(assignee.name)}</span>` : ''}
        <label class="small muted row gap-s" title="Users are split across this many PowerShell workers. Needs app-only certificate sign-in for more than 1 (Settings > Parallel).">Workers <select class="in" style="width:auto" data-act="workers">${[1, 2, 3, 4, 6, 8].map(n => `<option ${Number(w.settings.workers || 1) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        ${P.running ? `<button class="btn danger" data-act="stop-phase" data-phase="${P.id}">${I.stop} Stop</button>` : `<button class="btn primary" data-act="run-phase" data-phase="${P.id}" ${canRun ? '' : 'disabled title="Import users first"'}>${I.play} ${P.state === 'done' ? 'Run again' : P.state === 'pending' ? `Run ${P.label}` : 'Continue'}</button>`}
      </div></div>
      ${!w.users.length ? '<div class="card-b"><div class="callout warn">Import the user map on the <a href="#/wave/' + w.id + '/users">Users</a> tab first.</div></div>' : ''}
      ${groups.map(g => g.group && g.tasks.length > 1 ? `<div class="group"><div class="gl">Runs at the same time</div>${g.tasks.map(t => taskHtml(w, P, t)).join('')}</div>` : g.tasks.map(t => taskHtml(w, P, t)).join('')).join('')}
   </div>
   ${reps.length || maps.length ? `<div class="card"><div class="card-h"><h2>${P.label} reports</h2><span class="muted small">data stays in the app · download when needed</span>${maps.length ? `<a class="right small" href="#/wave/${w.id}/mapping">${maps.length} mapping files</a>` : ''}</div><div class="card-b row gap-s">${reps.map(r => `<button class="btn sm" data-act="open-report" data-key="${esc(r.key)}">${I.reports} ${esc(r.title)} <span class="faint">${r.rows}</span></button>`).join('')}</div></div>` : ''}
   </div>
   <div class="col gap-l">${terminalHtml(P)}${phaseChartsHtml(w, P)}</div></div>`;
  loadTerm(w);
}
function taskHtml(w, P, t) {
  const st = t.state || 'idle', c = t.counts || {};
  const tags = [t.parallel ? '<span class="tag par" title="Users are split across workers">parallel</span>' : '', t.gate === 'before' ? '<span class="tag gate">approval</span>' : t.gate === 'after' ? '<span class="tag gate">review</span>' : t.gate === 'handoff' ? '<span class="tag gate">hand-off</span>' : '', t.optional ? '<span class="tag">optional</span>' : '', t.monitor ? '<span class="tag">monitors</span>' : ''].join('');
  const icon = { done: '✓', failed: '!', running: '…', waiting: '⏸', skipped: '–' }[st] || '';
  const acts = [];
  if (t.scripts?.length) acts.push(`<button class="btn sm ghost" data-act="show-ps" data-scripts="${esc(t.scripts.join(','))}" data-title="${esc(t.title)}">${I.code} PowerShell</button>`);
  acts.push(`<button class="btn sm ghost" data-act="term-task" data-task="${t.id}">Log</button>`);
  acts.push(`<button class="btn sm ghost" data-act="shot" data-task="${t.id}" title="Add a screenshot to the runbook evidence">${I.cam} Evidence</button>`);
  if (st === 'failed') acts.push(`<button class="btn sm" data-act="task" data-do="retry" data-task="${t.id}">Retry</button>`);
  if (st === 'running' && t.monitor) acts.push(`<button class="btn sm" data-act="task" data-do="continue" data-task="${t.id}" title="Stop waiting; carry on with users already finished">Continue without waiting</button>`);
  if (['idle', 'failed', 'waiting'].includes(st) && (t.optional || isLead())) acts.push(`<button class="btn sm ghost" data-act="task" data-do="skip" data-task="${t.id}">Skip</button>`);
  if (['done', 'failed', 'skipped'].includes(st) && isLead()) acts.push(`<button class="btn sm ghost" data-act="task" data-do="reset" data-task="${t.id}" title="Mark as not started so it runs again">Reset</button>`);
  let gate = '';
  if (st === 'waiting') {
    const pv = t.preview || [];
    const approveTxt = t.wait === 'approval' ? (t.approveText || 'Approve') : t.wait === 'review' ? (t.approveText || 'Reviewed: continue') : t.wait === 'handoff' ? 'Team script finished: continue' : t.wait === 'ack' ? 'I have read the warnings: continue' : 'Done: continue';
    const blocked = t.wait === 'approval' && !S.wave.canApprove;
    gate = `<div class="gatebox"><b>${esc(WAIT_TXT[t.wait] || 'Waiting')}</b>${t.wait === 'approval' ? ` · ${pv.length} user(s)` : ''}
      ${pv.length ? `<div class="tbl-wrap"><table class="tbl dense"><tr><th>User</th><th>Address</th><th>Reason</th></tr>${pv.map(x => `<tr><td>${esc(x.user)}</td><td>${esc(x.addr)}</td><td>${esc(x.reason)}</td></tr>`).join('')}</table></div>` : ''}
      ${t.wait === 'ack' ? `<div class="small" style="margin:6px 0">${(S.wave.findings || []).filter(f => f.level === 'warn').slice(0, 8).map(f => `⚠ ${esc(f.title)}${f.user ? ` - ${esc(f.user)}` : ''}${f.msg ? `: ${esc(f.msg)}` : ''}`).join('<br>')}</div>` : ''}
      <div class="row gap-s" style="margin-top:6px"><input class="in" style="flex:1;min-width:180px" placeholder="Note for the audit (change number, who signed off…)" id="note-${t.id}">
      <button class="btn ${t.wait === 'approval' ? 'go' : 'primary'}" data-act="task" data-do="approve" data-task="${t.id}" ${blocked ? 'disabled' : ''}>${esc(approveTxt)}</button></div>
      ${blocked ? '<div class="small" style="margin-top:6px">Only a lead or manager can approve. They have been alerted by Teams / email.</div>' : ''}</div>`;
  }
  return `<div class="task ${st}" id="task-${t.id.replace('.', '-')}"><div class="ic">${icon}</div><div><div class="tt">${esc(t.title)}<span class="tags">${tags}</span></div>
    <div class="ds">${esc(t.desc || '')}</div>
    ${t.summary || t.error || t.note ? `<div class="sm">${t.error ? `<span style="color:var(--bad)">${esc(t.error)}</span>` : esc(t.summary)} ${c.ok || c.fail || c.warn ? `<span class="counts">${c.ok ? `<span class="ok">✓ ${c.ok}</span>` : ''}${c.fail ? `<span class="fail">✕ ${c.fail}</span>` : ''}${c.warn ? `<span class="warn">⚠ ${c.warn}</span>` : ''}</span>` : ''}${t.note && st === 'running' ? `<div class="small muted">${esc(t.note)}</div>` : ''}${t.workers > 1 ? `<span class="small faint"> · ${t.workers} workers</span>` : ''}${t.ended && st !== 'running' ? `<span class="small faint"> · ${fmtWhen(t.ended)}</span>` : ''}</div>` : ''}
    ${gate}<div class="acts">${acts.join('')}</div></div></div>`;
}
function terminalHtml(P) { return `<div class="term"><div class="term-h"><span class="lights"><i></i><i></i><i></i></span><b>PowerShell</b><span>live</span><select class="right" data-act="term-select">${P.tasks.map(t => `<option value="${t.id}" ${t.id === S.term.task ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></div><pre id="termPre"></pre></div>`; }
function colorLine(l) { const cls = /ERROR|failed|Failed:|exception/i.test(l) ? 'l-err' : /WARNING|warn|waiting/i.test(l) ? 'l-warn' : /: done|OK$|-> Success|finished in|Report saved|created|approved/i.test(l) ? 'l-ok' : /^\S+ ?(source|target)(-spo)?: \w+$|\[w\d+\]/.test(l.replace(/^\S+\s+/, '')) ? 'l-cmd' : ''; const m = /^(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d))\S*\s+(.*)$/.exec(l); return m ? `<span class="l-dim">${m[2]}</span> <span class="${cls}">${esc(m[3])}</span>` : `<span class="${cls}">${esc(l)}</span>`; }
async function loadTerm(w) { const pre = $('#termPre'); if (!pre) return; const r = await GET(`/api/waves/${w.id}/logs?task=${encodeURIComponent(S.term.task)}`).catch(() => ({ text: '' })); pre.innerHTML = (r.text || '').trim() ? r.text.trim().split('\n').map(colorLine).join('\n') : '<span class="l-dim">No output yet for this task. Press Run.</span>'; pre.scrollTop = pre.scrollHeight; }
function phaseChartsHtml(w, P) {
  const reps = w.reports.filter(r => r.phase === P.id && r.category !== 'mapping'); if (!reps.length) return `<div class="card pad"><h3>What happens in ${P.label}</h3><ol class="small muted" style="margin:8px 0 0;padding-left:18px">${P.tasks.map(t => `<li>${esc(t.title)}${t.gate === 'before' ? ' <b>(approval)</b>' : ''}${t.parallel ? ' · parallel' : ''}</li>`).join('')}</ol></div>`;
  return `<div class="card pad" id="phaseCharts"><h3>${P.label} at a glance</h3><div class="col" style="margin-top:10px" id="pcBody"><span class="muted small">Loading…</span></div></div>`;
}
async function fillPhaseCharts(w, P) {
  const box = $('#pcBody'); if (!box) return; const reps = w.reports.filter(r => r.phase === P.id && r.category !== 'mapping').slice(0, 6); let out = '';
  for (const meta of reps) { const r = await GET(`/api/waves/${w.id}/reports/${meta.key}`).catch(() => null); if (!r?.chart) continue; out += `<div><div class="small" style="font-weight:650;margin-bottom:6px">${esc(r.chart.label || r.title)}</div>${r.chart.type === 'donut' ? donut(r.chart.data, 120) : hbars(r.chart.data)}</div>`; }
  box.innerHTML = out || '<span class="muted small">Charts appear when the reports are ready.</span>';
}

/* ----- users ----- */
function renderUsers(w) {
  const f = S.usersFilter, q = S.usersQ.toLowerCase();
  const rows = w.users.filter(u => (f === 'all' || (f === 'invalid' && u.excluded) || (f === 'failed' && /Fail/i.test(u.mig?.status || '')) || (f === 'quest' && u.odb?.route === 'quest') || (f === 'native' && u.odb?.route === 'native') || (f === 'approval' && /NeedsApproval/i.test(u.mig?.status || ''))) && (!q || JSON.stringify([u.s, u.t, u.excluded, u.mig?.status]).toLowerCase().includes(q)));
  $('#wbody').innerHTML = `<div class="grid g-main"><div class="card"><div class="card-h"><h2>Users</h2><div class="seg">${[['all', 'All'], ['invalid', 'Invalid'], ['failed', 'Failed'], ['approval', 'Needs approval'], ['native', 'OneDrive 1st'], ['quest', 'OneDrive Quest']].map(([k, t]) => `<button class="${f === k ? 'on' : ''}" data-act="ufilter" data-f="${k}">${t}</button>`).join('')}</div><input class="in right" style="width:220px" placeholder="Search…" value="${esc(S.usersQ)}" data-act="uq"></div>
    <div class="tbl-wrap" style="max-height:640px"><table class="tbl dense"><tr><th>Name</th><th>Source</th><th>Target</th><th>Country</th><th>Pre-flight</th><th>Mailbox</th><th>%</th><th>OneDrive</th><th>Forwarding</th></tr>
    ${rows.slice(0, 600).map(u => `<tr><td>${esc(u.name || '')}</td><td>${esc(u.s)}</td><td>${esc(u.t)}</td><td class="small">${esc(u.country || '')}</td><td>${u.excluded ? `<span class="pill bad" title="${esc(u.excluded)}">Invalid</span> <span class="small">${esc(u.excluded)}</span>` : u.t0Invalid ? `<span class="pill bad">Invalid at T-0</span> <span class="small">${esc(u.t0Invalid)}</span>` : u.pf ? pill('ok', 'Valid') : '<span class="faint">-</span>'}</td><td>${u.mig ? pill(/Fail/i.test(u.mig.status) ? 'bad' : /Completed|Synced/i.test(u.mig.status) ? 'ok' : /Approval/i.test(u.mig.status) ? 'warn' : 'running', u.mig.status) : '<span class="faint">-</span>'}${u.mig?.error ? `<div class="small" style="color:var(--bad)">${esc(u.mig.error)}</div>` : ''}</td><td class="num">${u.mig?.pct ?? ''}</td><td>${u.odb ? `${u.odb.route === 'quest' ? '3rd (Quest)' : u.odb.route === 'native' ? '1st (native)' : 'none'}${u.odb.state ? ` · ${esc(u.odb.state)}` : ''}` : '<span class="faint">-</span>'}</td><td>${u.fwdCheck ? (u.fwdCheck.ok ? pill('ok', 'OK') : pill('bad', 'Mismatch')) : ''}</td></tr>`).join('')}</table>${rows.length > 600 ? `<div class="empty">Showing 600 of ${rows.length}. Use search.</div>` : ''}${!rows.length ? '<div class="empty">No users match.</div>' : ''}</div></div>
    <div class="col gap-l"><div class="card pad"><h3>Import the user map</h3><p class="small muted">CSV or Excel with <span class="mono">S-UserPrincipalName</span> and <span class="mono">T-UserPrincipalName</span> (S-Mail, T-Mail, display names, object IDs, Country and Migration Window are kept when present). Replaces the wave's users and resets its phases. For a whole batch list, use Waves › Import batch list.</p>
      <div class="row gap-s"><label class="btn">${I.up} Choose CSV / Excel<input type="file" accept=".csv,.xlsx,text/csv" hidden data-act="import-file"></label><a class="btn ghost" href="data:text/csv;charset=utf-8,S-UserPrincipalName%2CT-UserPrincipalName%2CS-PrimarySMTP%2CT-PrimarySMTP%2CRegion%0D%0Aadele.vance%40contoso.com%2Cadele.vance%40fabrikam.com%2Cadele.vance%40contoso.com%2Cadele.vance%40fabrikam.com%2CEU%0D%0A" download="users-template.csv">${I.dl} Template</a></div></div>
    <div class="card pad"><h3>T-3 business removal list</h3><p class="small muted">Paste addresses (or a CSV with an address column). The T-3 phase asks a lead to approve, then removes them from the batch.</p><textarea class="in" id="rmList" placeholder="user1@contoso.com&#10;user2@contoso.com">${esc((w.data.removeList || []).join('\n'))}</textarea><button class="btn" style="margin-top:8px" data-act="save-removals">Save list (${(w.data.removeList || []).length})</button></div>
    <div class="card pad"><h3>Rules findings</h3>${hbars(countBy(w.findings, 'title'))}</div></div></div>`;
}

/* ----- reports ----- */
function renderWaveReports(w, openKey, mapping) {
  const byPhase = {}; for (const r of w.reports.filter(r => mapping ? r.category === 'mapping' : r.category !== 'mapping')) (byPhase[r.phase] = byPhase[r.phase] || []).push(r);
  $('#wbody').innerHTML = `<div class="row" style="margin-bottom:12px"><span class="muted">${mapping ? 'Mapping files are built first (T-14, step 1) and rebuilt at the start of T-0 for the users still in the wave. Every later step reads from them. Download one to run a team script by hand, or upload a corrected copy with the same headers.' : 'Reports are kept inside the app with the same file names and headers as the team scripts. Download only when you need a file; upload a corrected copy with the same layout.'}</span><a class="btn right" href="/api/waves/${w.id}/reports-all.xlsx">${I.dl} All reports (.xlsx)</a></div>
  ${Object.keys(PH).filter(k => byPhase[k]).map(k => `<div class="card" style="margin-bottom:14px"><div class="card-h"><span class="ph ${k}">${PH[k]}</span><h2>${esc(w.phases.find(p => p.id === k)?.title || '')}</h2></div><div class="tbl-wrap"><table class="tbl"><tr><th>Report</th><th>File name</th><th class="num">Rows</th><th>Updated</th><th>Source</th><th></th></tr>${byPhase[k].map(r => `<tr class="click" data-act="open-report" data-key="${esc(r.key)}"><td><b>${esc(r.title)}</b></td><td class="mono small">${esc(r.fileName)}</td><td class="num">${r.rows}</td><td class="small">${fmtWhen(r.updated)}</td><td>${r.source === 'upload' ? pill('warn', 'uploaded') : '<span class="small muted">run</span>'}</td><td class="nowrap"><a class="btn sm" href="/api/waves/${w.id}/reports/${r.key}/download?fmt=csv" data-stop>CSV</a> <a class="btn sm" href="/api/waves/${w.id}/reports/${r.key}/download?fmt=xlsx" data-stop>Excel</a></td></tr>`).join('')}</table></div></div>`).join('') || `<div class="card empty">${mapping ? 'No mapping files yet. They are the first step of T-14.' : 'No reports yet. Run T-14.'}</div>`}`;
  if (openKey) openReport(w, openKey);
}
async function openReport(w, key) {
  const r = await GET(`/api/waves/${w.id}/reports/${encodeURIComponent(key)}`); S.report = { r, q: '', page: 0 };
  const statusCol = r.splitBy || ['Status', 'Result', 'MigrationState', 'Route', 'ok', 'AccessType'].find(c => r.columns.includes(c));
  const splits = r.splitBy ? Object.keys(countBy(r.rows, r.splitBy)) : [];
  modal(`<div class="modal-h"><div class="grow"><h2>${esc(r.title)}</h2><div class="small muted mono">${esc(r.fileName)} · ${r.rows.length} rows · ${esc(r.phaseLabel || '')} · ${fmtWhen(r.updated)}${r.source === 'upload' ? ' · uploaded copy' : ''}</div></div><button class="btn ghost" data-act="close">✕</button></div>
   <div class="modal-b"><div class="grid g2" style="margin-bottom:14px">
     ${r.chart ? `<div class="card pad"><div class="small" style="font-weight:650;margin-bottom:8px">${esc(r.chart.label)}</div>${r.chart.type === 'donut' ? donut(r.chart.data) : hbars(r.chart.data)}</div>` : ''}
     ${statusCol ? `<div class="card pad"><div class="small" style="font-weight:650;margin-bottom:8px">By ${esc(statusCol)}</div>${hbars(countBy(r.rows, statusCol))}</div>` : ''}</div>
   <div class="row gap-s" style="margin-bottom:10px"><input class="in" style="max-width:280px" placeholder="Filter rows…" data-act="rq"><span class="muted small" id="rqn"></span>
     <span class="right row gap-s"><a class="btn sm" href="/api/waves/${w.id}/reports/${key}/download?fmt=csv">${I.dl} CSV</a><a class="btn sm" href="/api/waves/${w.id}/reports/${key}/download?fmt=xlsx">${I.dl} Excel</a>
     ${splits.length ? `<select class="in" style="width:auto" data-act="split-dl"><option value="">Per ${esc(r.splitBy)}…</option>${splits.map(s => `<option>${esc(s)}</option>`).join('')}</select>` : ''}
     <label class="btn sm">${I.up} Upload corrected<input type="file" accept=".csv" hidden data-act="report-upload" data-key="${esc(key)}"></label><button class="btn sm" data-act="report-send" data-key="${esc(key)}">${I.send} Send to hierarchy</button></span></div>
   <div class="tbl-wrap" style="max-height:52vh" id="rtbl"></div></div>`, { wide: true });
  drawReportTable();
}
function drawReportTable() {
  const { r, q } = S.report; const rows = q ? r.rows.filter(x => JSON.stringify(x).toLowerCase().includes(q.toLowerCase())) : r.rows;
  $('#rqn').textContent = q ? `${rows.length} of ${r.rows.length}` : '';
  $('#rtbl').innerHTML = `<table class="tbl dense"><tr>${r.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr>${rows.slice(0, 500).map(x => `<tr>${r.columns.map(c => `<td class="ell" title="${esc(x[c])}">${esc(x[c])}</td>`).join('')}</tr>`).join('')}</table>${rows.length > 500 ? `<div class="empty">First 500 rows shown; download for all ${rows.length}.</div>` : ''}${!rows.length ? '<div class="empty">No rows.</div>' : ''}`;
}

/* ----- evidence ----- */
function renderEvidence(w) {
  const order = w.phases.flatMap(p => p.tasks.map(t => t.id)); const ev = [...w.evidence].sort((a, b) => order.indexOf(a.task) - order.indexOf(b.task));
  $('#wbody').innerHTML = `<div class="row" style="margin-bottom:12px"><span class="muted">Every task records who ran it, when, the result, the PowerShell steps and the last log lines. Add screenshots with the Evidence button on a task (paste with Ctrl+V).</span>
   <span class="right row gap-s"><a class="btn" href="/api/waves/${w.id}/runbook.xlsx">${I.dl} Evidence workbook (.xlsx)</a><a class="btn" href="/api/waves/${w.id}/runbook.html" target="_blank">Evidence pack (print to PDF)</a></span></div>
   <div class="callout" style="margin-bottom:14px"><b>Client runbook template:</b> not connected yet. When it arrives, drop it in <span class="mono">config/runbook-template.xlsx</span> and map the cells in <span class="mono">config/runbook-map.json</span>; the app then fills it. Until then the workbook above carries the same content.</div>
   ${ev.map(e => `<div class="card pad" style="margin-bottom:10px"><div class="row"><span class="ph ${e.phase}">${PH[e.phase] || ''}</span><b>${esc(e.title)}</b>${pill(e.state, STATE_TXT[e.state])}<span class="right small muted">${esc(e.byName || '')} · ${fmtWhen(e.at)}</span><button class="btn sm" data-act="shot" data-task="${e.task}">${I.cam} Add screenshot</button></div>
     <div class="small" style="margin-top:6px">${esc(e.summary)}</div>${e.scripts?.length ? `<div class="small muted">PowerShell: ${e.scripts.map(s => `<span class="mono">${esc(s)}</span>`).join(', ')}</div>` : ''}
     ${e.log?.length ? `<details style="margin-top:6px"><summary class="small muted" style="cursor:pointer">Log excerpt (${e.log.length} lines)</summary><pre class="code" style="margin-top:6px">${esc(e.log.join('\n'))}</pre></details>` : ''}
     ${e.shots?.length ? `<div class="shots">${e.shots.map(s => `<img src="/api/waves/${w.id}/evidence/file/${encodeURIComponent(s.file)}" alt="${esc(s.name)}" title="${esc(s.name)} · ${esc(s.byName || '')}" data-act="zoom">`).join('')}</div>` : ''}</div>`).join('') || '<div class="card empty">No evidence yet. It is recorded as tasks run.</div>'}`;
}
function shotModal(taskId) {
  modal(`<div class="modal-h"><h2>Add a screenshot</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b col"><label class="field"><span>Caption</span><input id="shotName" value="Screenshot" autofocus></label>
  <div class="paste" id="pasteZone" tabindex="0">Paste an image here (Ctrl+V / ⌘V), drop a file, or <label style="color:var(--brand);cursor:pointer">choose one<input type="file" accept="image/*" hidden id="shotFile"></label></div><div id="shotPrev"></div></div>
  <div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="shot-save" data-task="${taskId}" disabled id="shotSave">Save to evidence</button></div>`);
  const z = $('#pasteZone'); const take = f => { if (!f || !/^image\//.test(f.type)) return toast('That is not an image', 'bad'); const rd = new FileReader(); rd.onload = () => { S.shot = rd.result; $('#shotPrev').innerHTML = `<img src="${rd.result}" style="max-width:100%;border-radius:8px;border:1px solid var(--line);margin-top:10px">`; $('#shotSave').disabled = false; }; rd.readAsDataURL(f); };
  z.addEventListener('paste', e => take([...e.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile()));
  document.addEventListener('paste', S.pasteHandler = e => { if (!$('#pasteZone')) return document.removeEventListener('paste', S.pasteHandler); take([...e.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile()); });
  z.addEventListener('dragover', e => { e.preventDefault(); z.classList.add('on'); }); z.addEventListener('dragleave', () => z.classList.remove('on')); z.addEventListener('drop', e => { e.preventDefault(); z.classList.remove('on'); take(e.dataTransfer.files[0]); });
  $('#shotFile').addEventListener('change', e => take(e.target.files[0]));
}

/* ----- wave settings ----- */
function renderWaveSettings(w) {
  const s = w.settings, ro = w.canEdit ? '' : 'disabled';
  const f = (path, label, val, attrs = '') => `<label class="field"><span>${esc(label)}</span><input data-path="${path}" value="${esc(val ?? '')}" ${attrs} ${ro}></label>`;
  $('#wbody').innerHTML = `<form id="wsForm" class="col gap-l">
   <div class="card pad"><h2>Wave</h2><div class="form" style="margin-top:12px">${f('name', 'Name', w.name)}${f('t0', 'T-0 (cutover date)', w.t0, 'type="date"')}${f('settings.batch', 'Batch', s.batch)}${f('settings.subBatch', 'Sub-batch', s.subBatch)}${f('settings.region', 'Region', s.region)}
     <label class="field"><span>Tooling</span><select data-path="settings.tooling" ${ro}><option value="1st" ${s.tooling === '1st' ? 'selected' : ''}>1st party</option><option value="3rd" ${s.tooling === '3rd' ? 'selected' : ''}>3rd party</option></select></label>
     ${f('settings.batchMax', 'Batch size limit', s.batchMax, 'type="number"')}${f('settings.pollSeconds', 'Monitor every (seconds)', s.pollSeconds, 'type="number"')}
     <label class="field"><span>Tenant sign-in</span><select data-path="settings.signIn" ${ro}><option value="device" ${s.signIn === 'device' ? 'selected' : ''}>Device code (works from any PC)</option><option value="browser" ${s.signIn === 'browser' ? 'selected' : ''}>Sign-in pop-up on this machine</option></select></label></div></div>
   <div class="grid g2"><div class="card pad"><h2 style="color:var(--src)">Source tenant</h2><div class="form" style="margin-top:12px">${f('settings.source.tenant', 'Tenant domain', s.source?.tenant)}${f('settings.source.tenantId', 'Tenant ID', s.source?.tenantId)}${f('settings.source.spoAdminUrl', 'SharePoint admin URL', s.source?.spoAdminUrl)}${f('settings.source.myHostUrl', 'OneDrive host URL', s.source?.myHostUrl)}${f('settings.source.eligibleGroup', 'Migration eligibility group', s.source?.eligibleGroup)}</div></div>
     <div class="card pad"><h2 style="color:var(--tgt)">Target tenant</h2><div class="form" style="margin-top:12px">${f('settings.target.tenant', 'Tenant domain', s.target?.tenant)}${f('settings.target.tenantId', 'Tenant ID', s.target?.tenantId)}${f('settings.target.spoAdminUrl', 'SharePoint admin URL', s.target?.spoAdminUrl)}${f('settings.target.myHostUrl', 'OneDrive host URL', s.target?.myHostUrl)}${f('settings.target.migrationEndpoint', 'Migration endpoint', s.target?.migrationEndpoint)}${f('settings.target.deliveryDomain', 'Target delivery domain', s.target?.deliveryDomain)}</div></div></div>
   <div class="grid g2"><div class="card pad"><h2>PIM roles</h2><div class="form" style="margin-top:12px;grid-template-columns:1fr"><label class="field"><span>Source (one per line)</span><textarea data-path="settings.pim.source" data-lines ${ro}>${esc((s.pim?.source || []).join('\n'))}</textarea></label><label class="field"><span>Target (one per line)</span><textarea data-path="settings.pim.target" data-lines ${ro}>${esc((s.pim?.target || []).join('\n'))}</textarea></label>${f('settings.pim.hours', 'Hours', s.pim?.hours, 'type="number"')}${f('settings.pim.ticket', 'Change / ticket number', s.pim?.ticket)}</div></div>
     <div class="card pad"><h2>Team scripts (plug-in slots)</h2><p class="small muted">Run your own scripts headless from a task. Leave empty to use the built-in step or a hand-off. Paths are absolute, or relative to the folder below. Scripts must take parameters and not prompt.</p><div class="form" style="margin-top:8px;grid-template-columns:1fr">${f('settings.teamScriptsDir', 'Team scripts folder', s.teamScriptsDir)}${[['questPreload', 'Quest ODM preload (T-10)'], ['questFinalise', 'Quest ODM finalise (T-0)'], ['questRemovals', 'Quest removals (T-3)'], ['delegations', 'Delegation re-apply (T-0)'], ['enp', 'Endpoint script 1 (T-0)']].map(([k, l]) => f(`settings.teamScripts.${k}`, l, s.teamScripts?.[k])).join('')}</div></div></div>
   ${w.canEdit ? `<div class="row"><button class="btn primary" data-act="save-wave" type="button">Save settings</button>${isLead() ? `<button class="btn" type="button" data-act="archive-wave">${w.archived ? 'Unarchive' : 'Archive'}</button><button class="btn danger right" type="button" data-act="delete-wave">Delete wave</button>` : ''}</div>` : '<div class="muted small">Read-only: only the owner, assignees, leads and managers can change this wave.</div>'}</form>`;
}
async function renderAudit(w) {
  const a = await GET(`/api/waves/${w.id}/audit`);
  $('#wbody').innerHTML = `<div class="card"><div class="tbl-wrap" style="max-height:70vh"><table class="tbl dense"><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr>${a.map(x => `<tr><td class="nowrap small">${new Date(x.at).toLocaleString()}</td><td>${esc(x.name || x.person || '')}</td><td class="mono small">${esc(x.action)}</td><td class="small">${esc(x.task || '')} ${esc(x.summary || x.error || (x.rec ? `${x.rec.kind}${x.rec.users ? ` (${x.rec.users.length} users)` : ''}${x.rec.note ? ' - ' + x.rec.note : ''}` : '') || (x.count != null ? x.count + ' rows' : ''))}</td></tr>`).join('')}</table></div></div>`;
}

/* ---------------- CALENDAR ---------------- */
async function viewCalendar() {
  crumbs('<b>Calendar</b>');
  const base = S.calMonth || today().slice(0, 7); const [y, m] = base.split('-').map(Number);
  const first = new Date(y, m - 1, 1), start = addDays(`${y}-${String(m).padStart(2, '0')}-01`, -((first.getDay() + 6) % 7)), end = addDays(start, 41);
  const ev = await GET(`/api/calendar?from=${start}&to=${end}${S.calMine ? '&mine=1' : ''}`); S.cal = ev; const td = today();
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  $('#view').innerHTML = `<div class="row"><h1>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h1><div class="row gap-s" style="margin-left:12px"><button class="btn sm" data-act="cal-move" data-n="-1">‹</button><button class="btn sm" data-act="cal-move" data-n="0">Today</button><button class="btn sm" data-act="cal-move" data-n="1">›</button></div>
   <div class="right row gap-s"><div class="seg"><button class="${S.calMine ? '' : 'on'}" data-act="cal-mine" data-v="0">Everyone</button><button class="${S.calMine ? 'on' : ''}" data-act="cal-mine" data-v="1">Mine</button></div>${isLead() ? `<button class="btn" data-act="sched-import">${I.up} Import schedule (Excel)</button>` : ''}<button class="btn" data-act="cal-sub">Subscribe in Outlook</button><button class="btn primary" data-act="cal-add">+ Event</button></div></div>
   <div class="row small muted" style="margin:10px 0 12px;gap:14px">${Object.entries(PH).map(([k, l]) => `<span class="row gap-s"><span class="ph ${k}">${l}</span></span>`).join('')}<span>Struck through = done · red = overdue. Phase dates follow each wave's T-0; move T-0 in the wave settings and the plan moves.</span></div>
   <div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="hd">${d}</div>`).join('')}
   ${days.map(d => { const list = ev.filter(e => e.date === d); return `<div class="day ${d.slice(0, 7) !== base ? 'out' : ''} ${d === td ? 'today' : ''}"><div class="n"><b>${Number(d.slice(8))}</b>${list.length > 2 ? `<span class="faint">${list.length}</span>` : ''}</div>${list.slice(0, list.length > 6 ? 5 : 6).map(e => `<div class="ev ${e.kind === 'phase' ? e.phase : ''} ${e.state === 'done' ? 'done' : ''} ${e.kind === 'phase' && e.date < td && e.state !== 'done' ? 'late' : ''}" data-act="cal-ev" data-id="${esc(e.id)}" title="${esc(e.kind === 'phase' ? `${e.label} ${e.waveName}: ${e.state} · ${e.assigneeName || 'unassigned'}${e.window && e.phase === 't0' ? ` · cutover ${e.window} UTC` : ''}${e.team ? ` · owner ${e.team}` : ''}${e.fromSchedule ? ' · date from the imported schedule' : ''}` : e.title)}">${e.kind === 'phase' ? `<b>${e.label}</b> ${esc(e.waveName.split(' ')[0])}${e.phase === 't0' && e.window ? ` <span class="faint">${esc(e.window)}</span>` : ''}` : `● ${esc(e.title)}`}<span class="who">${esc(initials(e.assigneeName || ''))}</span></div>`).join('')}${list.length > 6 ? `<div class="ev" data-act="cal-day" data-d="${d}" style="justify-content:center;font-weight:650">+${list.length - 5} more</div>` : ''}</div>`; }).join('')}</div>`;
}

/* ---------------- TEAM ---------------- */
async function viewTeam() {
  crumbs(`<b>${isLead() ? 'Team' : 'My activity'}</b>`);
  const team = await GET('/api/team'); S.people = team; S.teamData = team;
  const sel = S.teamSel && team.find(p => p.id === S.teamSel) ? S.teamSel : (isLead() ? null : S.me.id);
  const act = await GET(`/api/activity?limit=150${sel ? `&person=${sel}` : ''}`).catch(() => []);
  const roots = team.filter(p => !p.parent || !team.some(x => x.id === p.parent));
  const kids = id => team.filter(p => p.parent === id && !p.disabled);
  const card = p => `<div class="card person ${sel === p.id ? 'sel' : ''}" data-act="team-sel" data-id="${p.id}"><div class="row" style="gap:10px">${avatar(p, p.presence.status, true)}<div class="grow"><div class="nm">${esc(p.name)}</div><div class="role">${esc(p.title || p.role)}</div></div></div>
    <div class="st"><span class="dot ${p.presence.status}"></span> ${esc(presenceText(p.presence))}</div>${p.agent?.online ? `<div class="small" style="color:var(--ok)" title="Sub-hub agent connected since ${esc(p.agent.since || '')}">● VM ${esc(p.agent.host || '')} connected</div>` : p.agent?.lastSeen ? `<div class="small faint">○ VM ${esc(p.agent.host || '')} offline</div>` : ''}
    <div class="mini"><span><b>${p.presence.activeMinutesToday || 0}</b> min today</span><span><b>${p.due.today.length}</b> due</span>${p.due.overdue.length ? `<span style="color:var(--bad)"><b>${p.due.overdue.length}</b> overdue</span>` : ''}</div></div>`;
  const level = list => list.length ? `<div class="lvl">${list.map(card).join('')}</div>` : '';
  const levels = []; let cur = roots; while (cur.length && levels.length < 5) { levels.push(cur); cur = cur.flatMap(p => kids(p.id)); }
  const online = team.filter(p => ['online', 'working'].includes(p.presence.status)).length;
  $('#view').innerHTML = `<div class="row"><h1>${isLead() ? 'Team' : 'My activity'}</h1>${isLead() ? `<span class="muted">${online} of ${team.length} online now</span>` : ''}<span class="right row gap-s"><button class="btn" data-act="connect-vm">Connect my VM</button>${isLead() ? `<button class="btn" data-act="add-person">+ Add person</button>` : ''}</span></div>
   ${isLead() ? `<p class="small muted" style="margin:6px 0 16px">Live from sign-ins, heartbeats and the tasks people run. Results flow up the tree: each engineer's phases report to their lead and manager. Everyone can see what is recorded about them.</p><div class="card pad" style="overflow-x:auto"><div class="tree">${levels.map(level).join('')}</div></div>` : ''}
   <div class="grid g2" style="margin-top:16px"><div class="card"><div class="card-h"><h2>${sel ? `Activity: ${esc(team.find(p => p.id === sel)?.name || '')}` : 'Team activity'}</h2>${sel && isLead() ? `<button class="btn sm right" data-act="team-sel" data-id="">Everyone</button>${S.me.role === 'manager' ? `<button class="btn sm" data-act="edit-person" data-id="${sel}">Edit</button>` : ''}` : ''}</div><div class="card-b" style="max-height:520px;overflow:auto">${feedDays(act)}</div></div>
   <div class="card"><div class="card-h"><h2>Today's sign-ins</h2></div><div class="tbl-wrap"><table class="tbl dense"><tr><th>Person</th><th>First sign-in</th><th>Now</th><th class="num">Active</th><th>Due / overdue</th></tr>${team.filter(p => isLead() || p.id === S.me.id).map(p => { const fs = (S.teamAct || act).filter(a => a.person === p.id && a.action === 'signin' && new Date(a.at).toDateString() === new Date().toDateString()).pop(); return `<tr class="click" data-act="team-sel" data-id="${p.id}"><td class="row gap-s">${avatar(p, p.presence.status)} ${esc(p.name)}</td><td>${fs ? fmtTime(fs.at) : '<span class="faint">-</span>'}</td><td>${pill(p.presence.status === 'working' ? 'running' : p.presence.status === 'online' ? 'ok' : p.presence.status === 'away' ? 'warn' : 'idle', p.presence.status)}</td><td class="num">${p.presence.activeMinutesToday || 0} min</td><td>${p.due.today.length} / <span style="color:${p.due.overdue.length ? 'var(--bad)' : 'inherit'}">${p.due.overdue.length}</span></td></tr>`; }).join('')}</table></div></div></div>`;
  if (!sel) S.teamAct = act;
}
function feedDays(list) { if (!list.length) return '<div class="muted small">No activity recorded.</div>'; const by = {}; for (const a of list) { const d = new Date(a.at).toDateString(); (by[d] = by[d] || []).push(a); } return Object.entries(by).map(([d, l]) => `<div class="role" style="margin:8px 0 2px">${d === new Date().toDateString() ? 'Today' : esc(d)}</div>${feed(l)}`).join(''); }
async function connectVmModal() {
  const r = await GET('/api/agent/me'); const st = r.status || {}; const k = S.vmKey;
  const cmd = k ? `powershell -ExecutionPolicy Bypass -File .\\start.ps1 -Agent -Hub ${k.hub} -Key ${k.token}${/^https:/.test(k.hub) ? ' -Insecure' : ''}` : '';
  modal(`<div class="modal-h"><h2>Connect my VM (sub-hub)</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b">
   <div class="callout ${st.online ? 'ok' : ''}">${st.online ? `Connected: <b>${esc(st.host)}</b> (${esc(st.user)}), PowerShell ${esc(st.pwsh)}, since ${new Date(st.since).toLocaleTimeString()}. Your steps run on this VM with your own sign-in.` : 'Not connected. Your PowerShell steps run on the hub.'}</div>
   <p class="small" style="margin-top:12px">Run your migration steps on your own client VM: your account, your trusted IP, your sign-in pop-up. The VM only calls <b>out</b> to the hub, so nothing has to be opened on it. The terminal, reports and live status still show here for everyone.</p>
   <ol class="small" style="margin:10px 0 0 18px;line-height:1.8">
    <li>On your VM: <a href="/api/agent/package">download the app package</a> (or use the same zip as the hub) and unzip it.</li>
    <li>First time only, in that folder: <span class="mono">powershell -ExecutionPolicy Bypass -File .\\start.ps1 -Modules</span> (sets up PowerShell 7 and the modules, no admin), then stop it with Ctrl+C.</li>
    <li>Create your key below and run the command it shows. Leave that window open while you work.</li></ol>
   ${k ? `<label class="field" style="margin-top:12px"><span>Your command (shown once: copy it now)</span><textarea class="in mono" rows="3" readonly onclick="this.select()">${esc(cmd)}</textarea></label><p class="small muted">The key works only for this agent link, not for the rest of the app. ${/^https:/.test(k.hub) ? '-Insecure accepts the hub\'s self-signed certificate; drop it once the certificate is trusted.' : ''}</p>` : `<button class="btn primary" style="margin-top:12px" data-act="vm-key">${r.hasKey ? 'Create a new key' : 'Create my key'}</button>${r.hasKey ? ' <span class="small muted">You already have a key; a new one replaces it.</span>' : ''}`}
   <div style="margin-top:16px" class="row gap-s"><button class="btn" data-act="vm-test">Test where my steps run</button></div><div id="vmTestOut" style="margin-top:10px"></div>
  </div><div class="modal-f"><button class="btn" data-act="close">Close</button></div>`);
}
function personModal(p) {
  const team = S.teamData || S.people || [];
  modal(`<div class="modal-h"><h2>${p ? 'Edit person' : 'Add person'}</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b"><form id="pf" class="form">
   <label class="field"><span>Work email (UPN) used for Microsoft sign-in</span><input name="email" ${p ? '' : 'required autofocus'} value="${esc(p?.email && !/@demo\.local$/.test(p.email) ? p.email : '')}" placeholder="name@client.com"></label>
   <label class="field"><span>Name</span><input name="name" value="${esc(p?.name || '')}"></label><label class="field"><span>Title</span><input name="title" value="${esc(p?.title || '')}"></label>
   <label class="field"><span>Role</span><select name="role" ${S.me.role !== 'manager' ? 'disabled' : ''}>${['engineer', 'lead', 'manager'].map(r => `<option ${p?.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
   <label class="field"><span>Reports to</span><select name="parent">${team.filter(x => x.role !== 'engineer' && x.id !== p?.id).map(x => `<option value="${x.id}" ${(p ? p.parent : S.me.id) === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
   ${p ? `<label class="check"><input type="checkbox" name="disabled" ${p.disabled ? 'checked' : ''}> Disabled (cannot sign in)</label>` : ''}</form>
   <p class="small muted">Only people in this list can sign in with Microsoft: the email must match their client account. Their role comes from here, or from the app roles <span class="mono">Migration.Manager / Lead / Engineer</span> in Entra ID when those are assigned.</p></div>
   <div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="save-person" data-id="${p?.id || ''}">Save</button></div>`);
}

/* ---------------- REPORTS (all waves) ---------------- */
async function viewReports() {
  crumbs('<b>Reports</b>');
  const ws = await GET('/api/waves'); const full = await Promise.all(ws.filter(w => !w.archived).map(w => GET(`/api/waves/${w.id}`)));
  const rows = full.flatMap(w => w.reports.map(r => ({ ...r, wave: w }))).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  $('#view').innerHTML = `<div class="row"><h1>Reports</h1><span class="muted">${rows.length} report(s) across ${full.length} wave(s), newest first. Data stays here; download only what you need.</span></div>
   <div class="card" style="margin-top:14px"><div class="tbl-wrap" style="max-height:75vh"><table class="tbl"><tr><th>Wave</th><th>Phase</th><th>Report</th><th>File name</th><th class="num">Rows</th><th>Updated</th><th></th></tr>
   ${rows.map(r => `<tr class="click" data-act="goto" data-href="#/wave/${r.wave.id}/reports/${r.key}"><td>${esc(r.wave.name)}</td><td><span class="ph ${r.phase}">${PH[r.phase] || ''}</span></td><td><b>${esc(r.title)}</b></td><td class="mono small">${esc(r.fileName)}</td><td class="num">${r.rows}</td><td class="small">${fmtWhen(r.updated)}</td><td class="nowrap"><a class="btn sm" data-stop href="/api/waves/${r.wave.id}/reports/${r.key}/download?fmt=csv">CSV</a> <a class="btn sm" data-stop href="/api/waves/${r.wave.id}/reports/${r.key}/download?fmt=xlsx">Excel</a></td></tr>`).join('')}</table>${!rows.length ? '<div class="empty">No reports yet.</div>' : ''}</div></div>`;
}

/* ---------------- AI PM ---------------- */
async function viewAI() {
  crumbs('<b>AI PM</b>');
  const docs = await GET('/api/docs').catch(() => []);
  const sugs = ['What is due today?', 'Team status', 'Why are users invalid in MASS040?', 'MASS036 status', 'What does T-4 do?', 'Explain the x500 rule', 'How do I set up the Teams webhook?', 'How do parallel workers sign in?'];
  $('#view').innerHTML = `<div class="grid g-main"><div class="card chat"><div class="card-h"><h2>AI project manager</h2><span class="muted small">${S.ai ? 'Claude, with live data and your docs' : 'Built-in answers from live data and docs · add an Anthropic key in Settings for Claude'}</span><button class="btn sm ghost right" data-act="chat-clear">Clear</button></div>
     <div class="msgs" id="msgs">${S.chat.length ? S.chat.map(msgHtml).join('') : `<div class="msg ai">Hi ${esc(S.me.name.split(' ')[0])}. Ask me about waves, users, today's plan, the team, reports or how something works. I read the live hub and the team docs. I can't run PowerShell or approve gates; I'll tell you where to click.</div>`}</div>
     <div class="sugs">${sugs.map(s => `<button class="sug" data-act="ask" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
     <div class="composer"><textarea id="askBox" placeholder="Ask… (Enter to send, Shift+Enter for a new line)"></textarea><button class="btn primary" data-act="ask">${I.send}</button></div></div>
   <div class="col gap-l"><div class="card pad"><h2>Connect Claude (MCP)</h2><p class="small muted" style="margin-top:6px">Use this hub from Claude: it gets the same live tools (waves, today's plan, team, reports, docs) with your role.</p>
     <ol class="small" style="padding-left:18px;margin:8px 0"><li>Create your personal token (shown once).</li><li><b>Claude Desktop:</b> add the snippet below to <span class="mono">claude_desktop_config.json</span> and restart Claude.</li><li><b>claude.ai</b> custom connector: needs the hub on a public HTTPS address; URL <span class="mono">${esc(S.publicUrl)}/mcp?token=…</span> (keep it private).</li></ol>
     <button class="btn primary" data-act="mk-token">Create my token</button><div id="tokOut"></div>
     ${(S.me.tokens || []).length ? `<div class="small muted" style="margin-top:10px">Your tokens: ${S.me.tokens.map(t => `${esc(t.label)} (${fmtWhen(t.at)}) <a href="#" data-act="rm-token" data-id="${t.id}">revoke</a>`).join(' · ')}</div>` : ''}</div>
   <div class="card pad"><div class="row"><h2>Knowledge base</h2><span class="muted small">${docs.length} file(s)</span>${isLead() ? `<label class="btn sm right">${I.up} Add<input type="file" hidden multiple accept=".md,.txt,.html,.csv,.json,.ps1,.docx,.xlsx" data-act="doc-up"></label>` : ''}</div><p class="small muted" style="margin:6px 0">Runbooks, Microsoft articles (save as .docx/.txt), the script inventory, how-tos. The AI PM answers from these.</p>
     <div class="small" style="max-height:260px;overflow:auto">${docs.map(d => `<div class="row" style="padding:4px 0;border-bottom:1px solid var(--line)"><span class="grow mono ell">${esc(d.file)}</span><span class="faint">${Math.round(d.bytes / 1024)} KB</span></div>`).join('') || '<span class="muted">No documents yet.</span>'}</div></div></div></div>`;
  const box = $('#askBox'); box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
  $('#msgs').scrollTop = 1e9;
}
function md(t) { return esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/_\((.+?)\)_/g, '<i>($1)</i>').replace(/`([^`]+)`/g, '<span class="mono">$1</span>'); }
function msgHtml(m) { return `<div class="msg ${m.role === 'user' ? 'me' : 'ai'}">${m.role === 'user' ? esc(m.text) : md(m.text)}${m.meta ? `<div class="meta">${esc(m.meta)}</div>` : ''}</div>`; }
async function ask(q) {
  const box = $('#askBox'); q = q || box.value.trim(); if (!q) return; box.value = '';
  S.chat.push({ role: 'user', text: q }); $('#msgs').innerHTML = S.chat.map(msgHtml).join('') + '<div class="msg ai" id="thinking"><span class="muted">Checking the hub…</span></div>'; $('#msgs').scrollTop = 1e9;
  try { const r = await POST('/api/ai/ask', { question: q, history: S.chat.slice(0, -1).filter(m => !m.meta || true).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text })) }); S.chat.push({ role: 'assistant', text: r.text, meta: `${r.engine === 'claude' ? 'Claude' : 'Built-in'}${r.used?.length ? ' · used ' + [...new Set(r.used)].join(', ') : ''}` }); }
  catch (e) { S.chat.push({ role: 'assistant', text: 'Error: ' + e.message }); }
  $('#msgs').innerHTML = S.chat.map(msgHtml).join(''); $('#msgs').scrollTop = 1e9;
}

/* ---------------- SETTINGS (hub) ---------------- */
async function viewSettings() {
  crumbs('<b>Settings</b>');
  const { hub: h, env, runbook, pwsh, winps, os, node, data, docs } = await GET('/api/hub'); S.hubCfg = h;
  const f = (path, label, val, attrs = '') => `<label class="field"><span>${label}</span><input data-hpath="${path}" value="${esc(val ?? '')}" ${attrs}></label>`;
  const evs = Object.entries(h.notify.events || {});
  const ok = b => b ? '<span class="pill ok">set</span>' : '<span class="pill warn">not set</span>';
  $('#view').innerHTML = `<div class="row"><h1>Settings</h1><span class="muted">Hub-wide. Secrets are environment variables on the hub, never stored here.</span><button class="btn primary right" data-act="save-hub">Save settings</button></div>
  <div class="grid g2" style="margin-top:16px">
   <div class="card pad"><h2>General</h2><div class="form" style="margin-top:12px">${f('orgName', 'Organisation / team name', h.orgName)}${f('publicUrl', 'Hub address (for links in alerts and Outlook)', h.publicUrl, 'placeholder="https://jumpbox01.corp.local:4370"')}</div></div>
   <div class="card pad"><h2>Microsoft sign-in (Entra ID)</h2><div class="form" style="margin-top:12px"><label class="field"><span>Mode</span><select data-hpath="auth.mode"><option value="demo" ${h.auth.mode === 'demo' ? 'selected' : ''}>Demo (pick a person)</option><option value="entra" ${h.auth.mode === 'entra' ? 'selected' : ''}>Entra ID (production)</option></select></label>${f('auth.tenantId', 'Directory (tenant) ID', h.auth.tenantId)}${f('auth.clientId', 'Application (client) ID', h.auth.clientId)}${f('auth.redirectUri', 'Redirect URI', h.auth.redirectUri, `placeholder="${esc(location.origin)}/auth/callback"`)}</div><p class="small muted">Client secret: env <span class="mono">OC_AUTH_SECRET</span> ${ok(env.authSecret)}. App roles Migration.Manager / Lead / Engineer set roles at sign-in. Only people on the Team page (matched by email, or by name on their first sign-in) can get in.</p>
     <div class="row gap-s" style="margin-top:8px"><button class="btn sm" data-act="auth-check">Check sign-in setup</button><span class="small muted">Save first, then check. Switching to Entra ID is refused until the check can pass.</span></div><div id="authCheck" style="margin-top:10px"></div>
     <details class="small" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">What the client's Entra admin sets up (10 minutes)</summary><ol style="padding-left:18px;line-height:1.7"><li>Entra admin center › App registrations › <b>New registration</b>: name "One-Click Migration hub", single tenant.</li><li>Redirect URI, platform <b>Web</b>: the URI shown by "Check sign-in setup" (HTTPS, e.g. https://&lt;hub-vm&gt;:4370/auth/callback).</li><li>Certificates &amp; secrets › New client secret: put the value in the hub's <span class="mono">OC_AUTH_SECRET</span> environment variable (never in a file), restart the hub.</li><li>App roles: Migration.Manager, Migration.Lead, Migration.Engineer (allowed member types: Users/Groups).</li><li>Enterprise applications › the app › Properties: <b>Assignment required = Yes</b>; Users and groups: assign each person their role.</li><li>Copy the Directory (tenant) ID and Application (client) ID here, save, check, then set Mode to Entra ID and save.</li></ol><p class="muted">Locked out? Start the hub with <span class="mono">start.ps1 -PickPerson</span> to get the person picker back.</p></details></div>
   <div class="card pad"><h2>Teams alerts (Workflows webhook)</h2><label class="check" style="margin-top:10px"><input type="checkbox" data-hpath="notify.teams.enabled" ${h.notify.teams.enabled ? 'checked' : ''}> Post alerts to Teams</label><div class="form" style="margin-top:10px;grid-template-columns:1fr">${f('notify.teams.webhooks.team', 'Team channel webhook URL', h.notify.teams.webhooks.team, 'placeholder="https://…powerplatform.com…/workflows/…"')}${f('notify.teams.webhooks.managers', 'Managers channel webhook URL (overdue, daily summary)', h.notify.teams.webhooks.managers)}</div>
     <details class="small" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">How to get the webhook URL</summary><ol style="padding-left:18px"><li>In Teams, open the channel › ••• › <b>Workflows</b>.</li><li>Choose the template <b>"Send webhook alerts to a channel"</b> (or "Post to a channel when a webhook request is received").</li><li>Name it "One-Click Migration", pick the team and channel, then <b>Add workflow</b>.</li><li>Copy the URL it shows and paste it here. Treat it like a password.</li></ol><p class="muted">The old Incoming Webhook connector stopped working in May 2026; Workflows is the replacement. If your tenant blocks Workflows, use the channel's email address as an email alert recipient instead.</p></details>
     <button class="btn sm" style="margin-top:8px" data-act="test" data-what="teams">Send a test to Teams</button></div>
   <div class="card pad"><h2>Email alerts (Microsoft Graph)</h2><label class="check" style="margin-top:10px"><input type="checkbox" data-hpath="notify.email.enabled" ${h.notify.email.enabled ? 'checked' : ''}> Send alerts by email</label><div class="form" style="margin-top:10px">${f('notify.email.sender', 'Sender mailbox', h.notify.email.sender, 'placeholder="migration-alerts@company.com"')}${f('notify.email.tenantId', 'Tenant ID', h.notify.email.tenantId)}${f('notify.email.clientId', 'App (client) ID with Mail.Send', h.notify.email.clientId)}${f('notify.email.secretEnv', 'Secret env var name', h.notify.email.secretEnv)}</div><p class="small muted">Secret ${ok(env.mailSecret)}. Scope Mail.Send to the sender mailbox only (RBAC for Applications or an application access policy).</p><button class="btn sm" data-act="test" data-what="email">Send a test email to me</button></div>
   <div class="card pad"><h2>Which alert goes where</h2><table class="tbl dense" style="margin-top:8px"><tr><th>Event</th><th>Teams</th><th>Email</th></tr>${evs.map(([k, v]) => `<tr><td>${esc({ taskDone: 'Phase / step finished', taskFailed: 'Step failed', approvalNeeded: 'Waiting for approval or review', reportReady: 'Report sent to hierarchy', dailyReminder: 'Morning reminder per engineer', overdue: 'Overdue phase (lead + manager)', signIn: 'Engineer signed in (to lead + manager)', dailySummary: 'Evening team summary (managers)' }[k] || k)}</td>${['teams', 'email'].map(c => `<td><input type="checkbox" data-ev="${k}" data-ch="${c}" ${v.includes(c) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</table></div>
   <div class="card pad"><h2>Schedule and reminders</h2><div class="form" style="margin-top:12px">${f('schedule.reminderTime', 'Morning reminder', h.schedule.reminderTime, 'type="time"')}${f('schedule.overdueTime', 'Overdue check', h.schedule.overdueTime, 'type="time"')}${f('schedule.summaryTime', 'Daily summary', h.schedule.summaryTime, 'type="time"')}${f('schedule.idleMinutes', 'Away after (minutes)', h.schedule.idleMinutes, 'type="number"')}</div><label class="check" style="margin-top:10px"><input type="checkbox" data-hpath="schedule.workdaysOnly" ${h.schedule.workdaysOnly ? 'checked' : ''}> Move weekend phases to the Friday before</label>
     <div class="row gap-s" style="margin-top:10px"><button class="btn sm" data-act="test" data-what="reminders">Send today's reminders now</button><button class="btn sm" data-act="test" data-what="overdue">Run overdue check</button><button class="btn sm" data-act="test" data-what="summary">Send daily summary</button></div></div>
   <div class="card pad"><h2>Phase plan (days from T-0)</h2><div class="form" style="margin-top:12px">${Object.entries(PH).map(([k, l]) => f(`phases.${k}`, l, h.phases[k], 'type="number"')).join('')}</div><p class="small muted">Changing these moves every wave's calendar.</p></div>
   <div class="card pad"><h2>Parallel workers</h2><div class="form" style="margin-top:12px">${f('parallel.defaultWorkers', 'Default workers for new waves', h.parallel.defaultWorkers, 'type="number" min="1" max="8"')}${f('parallel.maxWorkers', 'Maximum', h.parallel.maxWorkers, 'type="number" min="1" max="16"')}${f('parallel.appAuth.appId', 'App ID (certificate sign-in)', h.parallel.appAuth.appId)}${f('parallel.appAuth.certThumbprint', 'Certificate thumbprint', h.parallel.appAuth.certThumbprint)}${f('parallel.appAuth.sourceOrg', 'Source organisation (xxx.onmicrosoft.com)', h.parallel.appAuth.sourceOrg)}${f('parallel.appAuth.targetOrg', 'Target organisation', h.parallel.appAuth.targetOrg)}</div><p class="small muted">Worker 1 is the engineer's own sign-in. Workers 2 to N sign in app-only with this certificate (installed in the hub's certificate store) so N interactive sign-ins are not needed. Without it, every task quietly uses 1 worker.</p></div>
   <div class="card pad"><h2>Approvals</h2><p class="small muted" style="margin:6px 0">Who can approve removals, cutover and exceptions.</p><label class="check"><input type="checkbox" data-appr="lead" ${(h.approvals?.roles || []).includes('lead') ? 'checked' : ''}> Leads</label> <label class="check" style="margin-left:12px"><input type="checkbox" data-appr="manager" ${(h.approvals?.roles || []).includes('manager') ? 'checked' : ''}> Managers</label> <label class="check" style="margin-left:12px"><input type="checkbox" data-appr="engineer" ${(h.approvals?.roles || []).includes('engineer') ? 'checked' : ''}> Engineers</label></div>
   <div class="card pad"><h2>AI PM</h2><div class="form" style="margin-top:12px">${f('ai.model', 'Claude model', h.ai.model)}${f('ai.keyEnv', 'API key env var', h.ai.keyEnv)}</div><p class="small muted">Key ${ok(env.aiKey)}. Without a key the AI PM answers from live data and docs with built-in logic.</p></div>
   <div class="card pad"><h2>Hub</h2><table class="tbl dense"><tr><td>PowerShell 7</td><td>${pwsh ? esc(pwsh) : '<span class="pill warn">not found: demo waves only</span>'}</td></tr><tr><td>Windows PowerShell (SharePoint)</td><td>${winps ? esc(winps) : '<span class="faint">n/a</span>'}</td></tr><tr><td>OS / Node</td><td>${esc(os)} · ${esc(node)}</td></tr><tr><td>Data folder</td><td class="mono small">${esc(data)}</td></tr><tr><td>Docs folder</td><td class="mono small">${esc(docs)}</td></tr><tr><td>Proofpoint env</td><td>${ok(env.proofpoint)}</td></tr><tr><td>Runbook template</td><td>${runbook.template && runbook.mapped ? '<span class="pill ok">connected</span>' : '<span class="pill warn">waiting for template</span>'}</td></tr></table></div>
  </div>`;
}
function collectHub() {
  const out = {}; const set = (path, v) => { const ks = path.split('.'); let o = out; ks.slice(0, -1).forEach(k => o = o[k] = o[k] || {}); o[ks[ks.length - 1]] = v; };
  $$('[data-hpath]').forEach(el => set(el.dataset.hpath, el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value));
  const ev = {}; $$('[data-ev]').forEach(el => { ev[el.dataset.ev] = ev[el.dataset.ev] || []; if (el.checked) ev[el.dataset.ev].push(el.dataset.ch); }); set('notify.events', ev);
  set('approvals.roles', $$('[data-appr]').filter(x => x.checked).map(x => x.dataset.appr));
  return out;
}


/* ---------------- imports ---------------- */
function impOpts() { const g = id => $(id)?.value; const assign = {}; $$('[data-imp-assign]').forEach(el => { if (el.value) assign[el.dataset.impAssign] = el.value; }); return { t0: g('#impT0'), owner: g('#impOwner'), batchSize: Number(g('#impSize') || 250), demo: !!$('#impDemo')?.checked, assign, skip: $$('[data-imp-skip]').filter(x => !x.checked).map(x => x.dataset.impSkip) }; }
function importMasterModal() {
  S.impKind = 'master'; S.imp = null; const ppl = S.people || [];
  modal(`<div class="modal-h"><div class="grow"><h2>Import batch list</h2><div class="small muted">The client batch list (CSV or Excel). One wave per sub-batch, split by migration window.</div></div><button class="btn ghost" data-act="close">✕</button></div>
  <div class="modal-b col"><div class="row gap-s"><label class="btn">${I.up} Choose file<input type="file" hidden accept=".csv,.xlsx" data-act="master-file"></label><span id="impName" class="muted small">No file chosen</span></div>
   <div class="form"><label class="field"><span>Programme T-0 (cutover day)</span><input type="date" id="impT0" data-act="imp-opt" value="${addDays(today(), 14)}"></label>
    <label class="field"><span>Sub-batch size</span><input type="number" id="impSize" data-act="imp-opt" value="250" min="50" max="2000"></label>
    <label class="field"><span>Owner</span><select id="impOwner">${ppl.filter(p => p.role !== 'engineer').map(p => `<option value="${p.id}" ${p.id === S.me.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    ${Object.entries(PH).map(([k, l]) => `<label class="field"><span>${l} engineer (all sub-batches)</span><select data-imp-assign="${k}"><option value="">assign later</option>${ppl.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`).join('')}</div>
   ${S.mode === 'demo' ? `<label class="check"><input type="checkbox" id="impDemo" ${S.live ? '' : 'checked'}> Simulated (nothing connects to Microsoft 365)${S.live ? ' <span class="faint">· leave unticked for a live wave</span>' : ''}</label>` : ''}
   <div id="impPrev"></div></div>
  <div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="master-apply" id="impGo" disabled>Create waves</button></div>`, { wide: true });
}
async function masterPreview() {
  const o = impOpts(); const r = await POST('/api/import/master/preview', { ...S.imp, t0: o.t0, batchSize: o.batchSize }); S.impPlan = r;
  $('#impPrev').innerHTML = `<div class="callout">${r.total} users · ${r.plan.length} sub-batch(es) · columns found: ${Object.values(r.columns).map(esc).join(', ')}</div>
   <div class="tbl-wrap" style="margin-top:10px;max-height:46vh"><table class="tbl dense"><tr><th></th><th>Sub-batch</th><th class="num">Users</th><th>Window</th><th>Cutover</th><th>Top countries</th></tr>
   ${r.plan.map(p => `<tr><td><input type="checkbox" data-imp-skip="${esc(p.key)}" ${p.exists ? '' : 'checked'}></td><td><b>${esc(p.key)}</b>${p.exists ? ' <span class="pill warn">exists</span>' : ''}</td><td class="num">${p.users}</td><td class="small">${esc(p.window || '-')}<div class="faint">${esc(p.label || '')}</div></td><td>${p.t0 ? fmtDate(p.t0) : '-'} ${p.timeUtc ? `<b>${esc(p.timeUtc)} UTC</b>` : ''}${p.dayOffset ? ` <span class="faint">(T${p.dayOffset})</span>` : ''}</td><td class="small">${p.countries.map(([c, n]) => `${esc(c)} ${n}`).join(', ')}</td></tr>`).join('')}</table></div>
   <p class="small muted">Untick a sub-batch to leave it out. Windows and regions come from config/batching.json. Each wave gets its own T-14 → T-0 plan from its cutover day.</p>`;
  $('#impGo').disabled = !r.plan.length;
}
function importSchedModal() {
  S.impKind = 'sched'; S.imp = null;
  modal(`<div class="modal-h"><div class="grow"><h2>Import the programme schedule</h2><div class="small muted">Excel or CSV from the client. Rows with a batch move the matching waves (T-0 and any phase dates given); other dated rows become calendar events.</div></div><button class="btn ghost" data-act="close">✕</button></div>
  <div class="modal-b col"><div class="row gap-s"><label class="btn">${I.up} Choose file<input type="file" hidden accept=".csv,.xlsx" data-act="sched-file"></label><span id="impName" class="muted small">No file chosen</span>
   <label class="field right" style="flex-direction:row;align-items:center;gap:8px"><span>Dates like 07/12/2026 are</span><select id="impFmt" data-act="imp-opt"><option value="auto">Auto</option><option value="dmy">Day / Month</option><option value="mdy">Month / Day</option></select></label></div>
   <label class="check"><input type="checkbox" id="impCreate" checked> Create planned waves for batches that are not in the hub yet (users can be imported later)</label><label class="check"><input type="checkbox" id="impPast" data-act="imp-opt"> Include rows in the past (completed batches and old events)</label><div id="impPrev"></div></div>
  <div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="sched-apply" id="impGo" disabled>Apply to the calendar</button></div>`, { wide: true });
}
async function schedPreview() {
  const r = await POST('/api/import/schedule/preview', { ...S.imp, dateFormat: $('#impFmt').value, includePast: $('#impPast').checked });
  const ph = (d, t = {}) => Object.entries(d).map(([k, v]) => `<span class="nowrap"><span class="ph ${k}" style="min-width:auto">${PH[k] || k.toUpperCase().replace('T', 'T-')}</span> ${fmtDate(v)}${t[k] ? ` <span class="faint">${esc(t[k])}</span>` : ''}</span>`).join(' &nbsp; ');
  const st = s => !s ? '' : pill(s === 'completed' ? 'ok' : s === 'cancelled' ? 'bad' : s === 'delayed' ? 'warn' : 'idle', s);
  const act = x => x.action === 'update' ? pill('ok', 'move waves') : x.action === 'create' ? pill('warn', 'new planned wave') : x.action === 'event' ? pill('idle', 'calendar event') : `<span class="faint small">skip · ${esc(x.reason || '')}</span>`;
  const sm = r.summary || {}; const show = r.rows.filter(x => x.action !== 'skip'), hid = r.rows.filter(x => x.action === 'skip');
  const row = x => `<tr class="${x.action === 'skip' ? 'faint' : ''}"><td>${act(x)}</td><td><b>${esc(x.batch || x.label || '')}</b> ${esc(x.sub || '')} ${esc(x.region || '')} ${st(x.status)}</td><td class="small">${ph(x.dates, x.teams)}</td><td class="small">${(x.waves || []).map(w => esc(w.name)).join(', ') || '-'}</td><td class="small">${esc((x.notes || '').slice(0, 140))}</td></tr>`;
  $('#impPrev').innerHTML = `<div class="row gap-s wrap" style="margin-top:8px">${pill('ok', `${sm.update || 0} move`)} ${pill('warn', `${sm.create || 0} new`)} ${pill('idle', `${sm.event || 0} events`)} <span class="muted small">${sm.skip || 0} skipped</span>${Object.keys(r.teams || {}).length ? `<span class="muted small right">Teams in the sheet: ${Object.entries(r.teams).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v)}`).join(' · ')}</span>` : ''}</div>
   ${r.ambiguous ? `<div class="callout warn">${r.ambiguous} date(s) could be day/month or month/day. Check the preview, or pick the format above.</div>` : ''}
   <div class="tbl-wrap" style="margin-top:10px;max-height:50vh"><table class="tbl dense"><tr><th>Action</th><th>Batch</th><th>Dates</th><th>Applies to</th><th>Notes</th></tr>
   ${show.map(row).join('') || `<tr><td colspan="5" class="empty">${r.rows.length ? 'Nothing to apply. Every row is skipped (see below). Import the batch list first, or tick “Include rows in the past”.' : 'No rows with a batch and a date were found. The sheet needs a header row with a Batch column and a T-0 / cutover / date column.'}</td></tr>`}
   ${hid.length ? `<tr><td colspan="5" class="small muted" style="padding-top:14px"><b>Skipped (${hid.length})</b></td></tr>${hid.map(row).join('')}` : ''}</table></div>`;
  $('#impGo').disabled = !show.length;
}

/* ---------------- live events ---------------- */
let refreshT = null;
function softRefresh() { clearTimeout(refreshT); refreshT = setTimeout(async () => {
  const [v, id, tab] = S.route; if ($('#modal:not(.hidden) input:focus, #modal:not(.hidden) textarea:focus') || document.activeElement?.matches('#wsForm input, #wsForm textarea, #rmList')) return;
  if (v === 'wave' && id) { const y = window.scrollY; await viewWave(id, tab, S.route[3]); window.scrollTo(0, y); } else if (v === 'today' || !v) viewToday(); else if (v === 'team') viewTeam(); else if (v === 'waves') viewWaves();
}, 450); }
function connectEvents() {
  const es = new EventSource('/api/events');
  es.onmessage = m => { const ev = JSON.parse(m.data);
    if (ev.type === 'log' && S.route[0] === 'wave' && ev.wave === S.route[1] && ev.task === S.term.task) { const pre = $('#termPre'); if (pre) { if (/No output yet/.test(pre.textContent)) pre.innerHTML = ''; pre.insertAdjacentHTML('beforeend', (pre.innerHTML ? '\n' : '') + colorLine(new Date(ev.at).toISOString() + '  ' + ev.text)); pre.scrollTop = pre.scrollHeight; } }
    else if (ev.type === 'wave' && S.route[0] === 'wave' && ev.wave === S.route[1]) softRefresh();
    else if ((ev.type === 'wave' || ev.type === 'waves') && ['today', 'waves'].includes(S.route[0])) softRefresh();
    else if (ev.type === 'calendar' && S.route[0] === 'calendar') viewCalendar();
    else if (ev.type === 'team' && S.route[0] === 'team') viewTeam();
    else if (ev.type === 'notify') { const r = ev.rec; if (isLead() || (r.to || []).includes(S.me.id)) { S.unread++; const b = $('#bellN'); b.textContent = S.unread; b.classList.remove('hidden'); if (/failed|approval|overdue/i.test(r.event)) toast(r.title, /failed/i.test(r.event) ? 'bad' : ''); } }
    else if (ev.type === 'agent') { if (ev.who === S.me?.id) toast(ev.status.online ? `Your VM ${ev.status.host} is connected: steps run there` : 'Your VM went offline: steps run on the hub', ev.status.online ? 'ok' : ''); if (['team', 'wave'].includes(S.route[0])) softRefresh(); }
    else if (ev.type === 'devicecode') { if (ev.person && S.me && ev.person !== S.me.id) return; S.devicecode = ev; toast(`Device code ${ev.code}: sign in to ${S.connecting?.[ev.session] || 'Microsoft'} (${String(ev.session).replace(/-spo$/, '')} tenant)`); if (S.route[0] === 'wave') softRefresh(); }
    else if (ev.type === 'connect') { if (ev.person !== S.me?.id) return; S.connecting = { ...(S.connecting || {}), [ev.session]: ev.service }; toast(`Connecting ${ev.service} · ${ev.side} tenant, for ${ev.task}. Sign in when asked.`); }
    else if (ev.type === 'sessions' && S.route[0] === 'wave' && ev.person === S.me?.id) softRefresh();
    else if (ev.type === 'report' && S.route[0] === 'wave' && ev.wave === S.route[1]) softRefresh();
  };
  es.onerror = () => { };
}
function heartbeat() { if (!S.me) return; POST('/api/heartbeat', { view: S.route[0], wave: S.route[0] === 'wave' ? S.route[1] : null, visible: document.visibilityState === 'visible' }).catch(() => { }); }

/* ---------------- actions ---------------- */
const filePayload = async f => /\.xlsx$/i.test(f.name) ? { xlsx: (await readFile(f, 'url')).split(',')[1], fileName: f.name } : { csv: await readFile(f), fileName: f.name };
const readFile = (f, as = 'text') => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; as === 'text' ? r.readAsText(f) : r.readAsDataURL(f); });
const A = {
  'demo-login': async el => { await POST('/api/auth/demo', { pid: el.dataset.id }); location.hash = '#/today'; location.reload(); },
  close: () => closeModal(),
  theme: () => { const d = document.documentElement, t = d.dataset.theme === 'dark' ? 'light' : 'dark'; d.dataset.theme = t; try { localStorage.setItem('oc-theme', t); } catch { } },
  menu: () => { const d = $('#meDrop'); if (d.innerHTML) return (d.innerHTML = ''); d.innerHTML = `<div class="card drop" style="width:240px;top:8px"><div class="it"><b>${esc(S.me.name)}</b><div class="small muted">${esc(S.me.email)}</div><div class="role">${esc(S.me.role)}</div></div><div class="it"><a href="#" data-act="logout">Sign out</a></div></div>`; },
  logout: async () => { await POST('/api/auth/logout'); location.hash = ''; location.reload(); },
  bell: async () => { const d = $('#bellDrop'); if (d.innerHTML) return (d.innerHTML = ''); S.unread = 0; $('#bellN').classList.add('hidden'); const list = await GET('/api/notifications'); d.innerHTML = `<div class="card drop">${list.map(r => `<div class="it"><div class="row"><b class="grow">${esc(r.title)}</b><span class="small faint">${fmtWhen(r.at)}</span></div>${r.text ? `<div class="small muted" style="white-space:pre-wrap">${esc(r.text).slice(0, 300)}</div>` : ''}<div class="small faint">${Object.entries(r.results || {}).map(([k, v]) => `${k}: ${v.ok ? 'sent' : v.skipped ? 'not set up' : 'failed'}`).join(' · ') || 'in-app only'}</div>${r.wave ? `<a class="small" href="#/wave/${r.wave}">Open wave</a>` : ''}</div>`).join('') || '<div class="it muted">No alerts yet.</div>'}</div>`; },
  goto: el => { location.hash = el.dataset.href; },
  'open-wave': el => { location.hash = `#/wave/${el.dataset.id}`; },
  'new-wave': () => newWaveModal(),
  'import-master': () => importMasterModal(),
  'master-apply': async () => { const o = impOpts(); const r = await POST('/api/import/master/apply', { ...S.imp, ...o }); closeModal(); toast(`${r.created.length} sub-batch wave(s) created`, 'ok'); S.imp = null; viewWaves(); },
  'sched-import': () => importSchedModal(),
  'sched-apply': async () => { const r = await POST('/api/import/schedule/apply', { ...S.imp, dateFormat: $('#impFmt').value, create: $('#impCreate').checked, includePast: $('#impPast').checked }); closeModal(); toast(`${r.updated} wave(s) moved, ${r.created} planned, ${r.events} event(s) added, ${r.skipped} skipped`, 'ok'); S.imp = null; viewCalendar(); },
  'create-wave': async () => { const fd = Object.fromEntries(new FormData($('#nw'))); const assign = {}; for (const k of Object.keys(PH)) if (fd['a_' + k]) assign[k] = fd['a_' + k]; const w = await POST('/api/waves', { ...fd, demo: !!fd.demo, assign }); closeModal(); toast('Wave created', 'ok'); location.hash = `#/wave/${w.id}/${w.users.length ? 't14' : 'users'}`; },
  'run-phase': async el => { await POST(`/api/waves/${S.wave.id}/phases/${el.dataset.phase}/run`); toast(`${PH[el.dataset.phase]} started`); },
  'stop-phase': async el => { await POST(`/api/waves/${S.wave.id}/phases/${el.dataset.phase}/stop`); toast('Stopping after the current step…'); },
  task: async el => { const note = $(`#note-${el.dataset.task.replace('.', '\\.')}`)?.value || ''; if (el.dataset.do === 'reset' && !confirm('Mark this task as not started?')) return; await POST(`/api/waves/${S.wave.id}/tasks/${el.dataset.task}/${el.dataset.do}`, { note }); toast(el.dataset.do === 'approve' ? 'Approved: continuing' : 'Done', 'ok'); },
  'term-task': el => { S.term.task = el.dataset.task; const sel = $('[data-act="term-select"]'); if (sel) sel.value = el.dataset.task; loadTerm(S.wave); $('.term')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); },
  'show-ps': async el => { const keys = el.dataset.scripts.split(','); const bodies = await Promise.all(keys.map(k => GET(`/api/scripts/${k}`))); modal(`<div class="modal-h"><div class="grow"><h2>PowerShell: ${esc(el.dataset.title)}</h2><div class="small muted">Exactly what runs in the PowerShell session. <span class="mono">$P</span> holds the parameters (users, batch name…) passed by the app.</div></div><button class="btn ghost" data-act="close">✕</button></div><div class="modal-b col">${bodies.map(b => `<div><div class="row" style="margin-bottom:6px"><b class="mono">${esc(b.key)}</b><button class="btn sm right" data-act="copy" data-text="${esc(b.body)}">Copy</button></div><pre class="code">${esc(b.body)}</pre></div>`).join('')}</div>`, { wide: true }); },
  copy: el => { navigator.clipboard?.writeText(el.dataset.text); toast('Copied', 'ok'); },
  'open-report': el => openReport(S.wave, el.dataset.key),
  shot: el => shotModal(el.dataset.task),
  'shot-save': async el => { await POST(`/api/waves/${S.wave.id}/evidence/${el.dataset.task}`, { name: $('#shotName').value, dataUrl: S.shot }); closeModal(); toast('Screenshot saved to the runbook evidence', 'ok'); },
  zoom: el => modal(`<div class="modal-h"><b>${esc(el.alt)}</b><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b"><img src="${el.src}" style="max-width:100%"></div>`, { wide: true }),
  signin: async el => { if (S.wave.demo) { await POST('/api/sessions/signin', { side: el.dataset.side, wave: S.wave.id }); toast(`Demo: signed in to ${el.dataset.side}`, 'ok'); return softRefresh(); } S.connecting = { ...(S.connecting || {}), [el.dataset.side]: 'Microsoft (Graph, for PIM and licences)' }; toast(`Starting ${el.dataset.side} sign-in… a device code will appear`); POST('/api/sessions/signin', { side: el.dataset.side, wave: S.wave.id }).then(r => { S.devicecode = null; toast(`Signed in: ${r.account}`, 'ok'); softRefresh(); }).catch(fail); },
  'dc-close': () => { S.devicecode = null; softRefresh(); },
  pim: () => pimModal(),
  'pim-run': async el => { const side = el.dataset.side, mode = el.dataset.mode; el.disabled = true; toast(mode === 'activate' ? `Activating PIM roles in ${side}…` : `Reading PIM roles in ${side}…`); try { const v = await POST(`/api/waves/${S.wave.id}/pim`, { side, action: mode }); S.wave.pim = v; pimModal(); toast(`PIM ${side}: ${v[side].filter(r => r.state === 'active').length} active`, 'ok'); } catch (e) { el.disabled = false; fail(e); } },
  ufilter: el => { S.usersFilter = el.dataset.f; renderUsers(S.wave); },
  'save-removals': async () => { const r = await POST(`/api/waves/${S.wave.id}/removelist`, { list: $('#rmList').value }); toast(`${r.count} address(es) on the T-3 list`, 'ok'); },
  'save-wave': async () => { const b = { settings: {} }; $$('#wsForm [data-path]').forEach(el => { const v = el.dataset.lines !== undefined ? el.value.split('\n').map(x => x.trim()).filter(Boolean) : el.type === 'number' ? Number(el.value) : el.value; const ks = el.dataset.path.split('.'); let o = b; ks.slice(0, -1).forEach(k => o = o[k] = o[k] || {}); o[ks[ks.length - 1]] = v; }); await PUT(`/api/waves/${S.wave.id}`, b); toast('Saved', 'ok'); },
  'archive-wave': async () => { await PUT(`/api/waves/${S.wave.id}`, { archived: !S.wave.archived }); toast('Updated', 'ok'); },
  'delete-wave': async () => { if (!confirm(`Delete ${S.wave.name}? It moves to data/deleted.`)) return; await DEL(`/api/waves/${S.wave.id}`); location.hash = '#/waves'; },
  'report-send': async el => { const r = await POST(`/api/waves/${S.wave.id}/reports/${el.dataset.key}/send`, {}); toast(r.summary, 'ok'); },
  'cal-move': el => { const n = Number(el.dataset.n); if (!n) S.calMonth = null; else { const [y, m] = (S.calMonth || today().slice(0, 7)).split('-').map(Number); const d = new Date(y, m - 1 + n, 1); S.calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; } viewCalendar(); },
  'cal-mine': el => { S.calMine = el.dataset.v === '1'; viewCalendar(); },
  'cal-ev': el => { const e = S.cal.find(x => x.id === el.dataset.id); if (!e) return; if (e.kind === 'phase') location.hash = `#/wave/${e.wave}/${e.phase}`; else modal(`<div class="modal-h"><h2>${esc(e.title)}</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b"><p>${fmtDate(e.date)}${e.assignee ? ` · ${esc(person(e.assignee)?.name || '')}` : ''}</p><p class="muted">${esc(e.notes || '')}</p></div><div class="modal-f"><button class="btn danger" data-act="cal-del" data-id="${e.id}">Delete</button><button class="btn" data-act="close">Close</button></div>`); },
  'cal-day': el => { const d = el.dataset.d, list = S.cal.filter(e => e.date === d); modal(`<div class="modal-h"><h2>${fmtDate(d)}</h2><span class="muted">${list.length} item(s)</span><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b">${list.map(e => e.kind === 'phase' ? evRow({ ...e, late: e.date < today() && e.state !== 'done' }) : `<div class="task evrow"><span class="ph custom">EVENT</span><div>${esc(e.title)}</div></div>`).join('')}</div>`); },
  'cal-del': async el => { await DEL(`/api/calendar/${el.dataset.id}`); closeModal(); viewCalendar(); },
  'cal-add': () => modal(`<div class="modal-h"><h2>Add an event</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b"><form id="cf" class="form"><label class="field"><span>Date</span><input type="date" name="date" value="${today()}"></label><label class="field"><span>Title</span><input name="title" autofocus placeholder="CAB, freeze window, client call…"></label><label class="field"><span>For</span><select name="assignee"><option value="">Everyone</option>${(S.people || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label class="field" style="grid-column:1/-1"><span>Notes</span><input name="notes"></label></form><p class="small muted">Phase events are created from each wave's T-0; add only meetings, freezes and reminders here.</p></div><div class="modal-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-act="cal-save">Add</button></div>`),
  'cal-save': async () => { await POST('/api/calendar', Object.fromEntries(new FormData($('#cf')))); closeModal(); viewCalendar(); },
  'cal-sub': async () => { const r = await POST('/api/tokens', { label: 'Outlook calendar' }); const url = `${S.publicUrl}/api/calendar.ics?token=${r.token}`; modal(`<div class="modal-h"><h2>Subscribe in Outlook</h2><button class="btn ghost right" data-act="close">✕</button></div><div class="modal-b col"><p>In Outlook: <b>Add calendar › Subscribe from web</b>, paste one of these links. Phases update when T-0 moves. The link carries a personal token: keep it to yourself.</p><label class="field"><span>Whole team plan</span><input class="in mono" readonly value="${esc(url)}"></label><label class="field"><span>Only my phases</span><input class="in mono" readonly value="${esc(url)}&mine=1"></label><div class="row gap-s"><a class="btn" href="${esc(url)}">${I.dl} Download .ics</a><a class="btn" href="${esc(url)}&mine=1">${I.dl} My phases (.ics)</a></div></div>`); },
  'team-sel': el => { S.teamSel = el.dataset.id || null; viewTeam(); },
  'add-person': () => personModal(null),
  'connect-vm': () => connectVmModal(),
  'auth-check': async () => { const b = $('#authCheck'); b.innerHTML = '<span class="muted">Checking...</span>'; try { const r = await GET('/api/auth/check'); b.innerHTML = `<table class="tbl dense">${r.checks.map(c => `<tr><td>${c.ok ? '<span style="color:var(--ok)">✓</span>' : c.warn ? '<span style="color:var(--warn)">!</span>' : '<span style="color:var(--bad)">✗</span>'}</td><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.detail)}</div></td></tr>`).join('')}</table>`; } catch (e) { b.innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; } },
  'vm-key': async () => { if (!confirm('Create a new key for your VM? Any older key stops working.')) return; const r = await POST('/api/agent/token', {}); S.vmKey = r; connectVmModal(); },
  'vm-test': async () => { const b = $('#vmTestOut'); b.innerHTML = '<span class="muted">Running a test step...</span>'; try { const r = await POST('/api/agent/test', {}); const mods = Object.entries(r.modules || {}); b.innerHTML = `<div class="callout ${r.where === 'vm' ? 'ok' : 'warn'}">Ran on <b>${r.where === 'vm' ? 'your VM' : 'the hub'}</b>${r.host ? ` (${esc(r.host)})` : ''}, PowerShell ${esc(r.ps || '')}</div><table class="tbl dense">${mods.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v ? esc(v) : '<span style="color:var(--bad)">missing: run start.ps1 -Modules on this machine</span>'}</td></tr>`).join('')}</table>`; } catch (e) { b.innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; } },
  'edit-person': el => personModal((S.teamData || []).find(p => p.id === el.dataset.id)),
  'save-person': async el => { const fd = Object.fromEntries(new FormData($('#pf'))); fd.disabled = !!fd.disabled; if (el.dataset.id) await PUT(`/api/people/${el.dataset.id}`, fd); else await POST('/api/people', fd); closeModal(); toast('Saved', 'ok'); viewTeam(); },
  ask: el => ask(el.dataset.q),
  'chat-clear': () => { S.chat = []; viewAI(); },
  'mk-token': async () => { const r = await POST('/api/tokens', { label: 'Claude' }); const cfg = JSON.stringify({ mcpServers: { 'one-click-migration': { command: 'node', args: ['C:\\Migration\\one-click-migration-v2\\tools\\mcp-stdio.js'], env: { OC_HUB: S.publicUrl, OC_TOKEN: r.token } } } }, null, 2); $('#tokOut').innerHTML = `<div class="callout warn" style="margin-top:10px">Copy it now; it is not shown again.</div><label class="field" style="margin-top:8px"><span>Token</span><input class="in mono" readonly value="${esc(r.token)}"></label><label class="field" style="margin-top:8px"><span>Claude Desktop config</span><textarea class="in" readonly style="min-height:200px">${esc(cfg)}</textarea></label><div class="small muted" style="margin-top:6px">claude.ai custom connector URL (public HTTPS hub only, keep it private): <span class="mono">${esc(S.publicUrl)}/mcp?token=${esc(r.token)}</span></div>`; },
  'rm-token': async el => { await DEL(`/api/tokens/${el.dataset.id}`); const r = await GET('/api/me'); Object.assign(S, r); viewAI(); },
  'save-hub': async () => { await PUT('/api/hub', { hub: collectHub() }); toast('Settings saved', 'ok'); viewSettings(); },
  test: async el => { if (['teams', 'email'].includes(el.dataset.what)) await PUT('/api/hub', { hub: collectHub() }); const r = await POST('/api/hub/test', { what: el.dataset.what }); toast(r.summary || 'Done', 'ok'); },
};
document.addEventListener('click', e => {
  if (e.target.closest('[data-stop]')) return;
  if (e.target === $('#modal')) return closeModal();
  const el = e.target.closest('[data-act]'); if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'button') return;
  if (el.tagName === 'INPUT' && el.type === 'checkbox') return;
  const fn = A[el.dataset.act]; if (!fn) return;
  if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
  if (el.tagName === 'BUTTON') e.preventDefault();
  if (!['bell', 'menu'].includes(el.dataset.act)) { const d = $('#bellDrop'); if (d) d.innerHTML = ''; const m = $('#meDrop'); if (m) m.innerHTML = ''; }
  Promise.resolve(fn(el, e)).catch(fail);
});
document.addEventListener('change', async e => {
  const el = e.target, act = el.dataset.act; if (!act) return;
  try {
    if (act === 'workers') { await PUT(`/api/waves/${S.wave.id}`, { settings: { workers: Number(el.value) } }); toast(`${el.value} worker(s)`, 'ok'); }
    else if (act === 'assign') { await PUT(`/api/waves/${S.wave.id}`, { assign: { [el.dataset.phase]: el.value || null } }); toast('Assigned: it is on their calendar and reminders', 'ok'); }
    else if (act === 'term-select') { S.term.task = el.value; loadTerm(S.wave); }
    else if (act === 'import-file') { await POST(`/api/waves/${S.wave.id}/users`, await filePayload(el.files[0])); toast('Users imported; phases reset', 'ok'); }
    else if (act === 'master-file' || act === 'sched-file') { S.imp = await filePayload(el.files[0]); $('#impName').textContent = el.files[0].name; await (act === 'master-file' ? masterPreview() : schedPreview()); }
    else if (act === 'imp-opt') { if (S.imp) await (S.impKind === 'master' ? masterPreview() : schedPreview()); }
    else if (act === 'report-upload') { const t = await readFile(el.files[0]); let r; try { r = await POST(`/api/waves/${S.wave.id}/reports/${el.dataset.key}/upload`, { csv: t }); } catch (x) { if (x.status === 400 && /Headers differ/.test(x.message) && confirm(x.message + '\n\nUpload anyway with your columns?')) r = await POST(`/api/waves/${S.wave.id}/reports/${el.dataset.key}/upload`, { csv: t, force: true }); else throw x; } toast(`Uploaded ${r.rows} rows`, 'ok'); closeModal(); }
    else if (act === 'split-dl' && el.value) { location.href = `/api/waves/${S.wave.id}/reports/${S.report.r.key}/download?fmt=csv&split=${encodeURIComponent(S.report.r.splitBy)}&value=${encodeURIComponent(el.value)}`; el.value = ''; }
    else if (act === 'doc-up') { for (const f of el.files) { const d = await readFile(f, 'url'); await POST('/api/docs', { name: f.name, data: d.split(',')[1] }); } toast('Added to the knowledge base', 'ok'); viewAI(); }
  } catch (x) { fail(x); }
});
document.addEventListener('input', e => { const el = e.target; if (el.dataset.act === 'uq') { S.usersQ = el.value; clearTimeout(S.uqT); S.uqT = setTimeout(() => { renderUsers(S.wave); const i = $('[data-act="uq"]'); i.focus(); i.setSelectionRange(999, 999); }, 250); } if (el.dataset.act === 'rq') { S.report.q = el.value; drawReportTable(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal(); });
const _vw = viewWave; viewWave = async (...a) => { await _vw(...a); const w = S.wave, P = w && w.phases.find(p => p.id === S.waveTab); if (P) fillPhaseCharts(w, P); };
boot();
})();
