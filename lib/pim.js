'use strict';
/* PIM role tracking per wave.
   w.data.pim = { source: { <role>: rec }, target: { <role>: rec }, history: [ { at, side, role, event, by, note } ] }
   rec = { role, state, eligible, activatedAt, until, requestedAt, hours, by, message, checkedAt, uses: { <taskId>: { title, first, last, n } } }
   PIM is never required to run a step: steps connect on their own. This module only records what was active, when, for how long,
   and which steps ran while each role was active. */

/* What each role is for. Shown in the PIM panel; edit freely. */
const ROLE_USE = {
  'Exchange Administrator': 'Everything in Exchange Online',
  'Exchange Recipient Administrator': 'Mailboxes, MailUsers, pre-flight, delegations, forwarding, migration batches',
  'Microsoft 365 Migration Administrator': 'Migration endpoints and batches',
  'SharePoint Administrator': 'OneDrive checks and moves, cross-tenant compatibility',
  'Global Reader': 'Read-only checks and reports',
  'Groups Administrator': 'Groups (endpoint steps)',
  'Intune Administrator': 'Devices (endpoint steps)',
  'User Administrator': 'Users and licences',
  'License Administrator': 'Licences',
};

/* Which roles a kind of step relies on (any one of them is enough). */
const KIND_ROLES = {
  exo: ['Exchange Recipient Administrator', 'Exchange Administrator', 'Microsoft 365 Migration Administrator', 'Global Administrator'],
  spo: ['SharePoint Administrator', 'Global Administrator'],
};

const now = () => new Date().toISOString();
const ms = x => (x ? new Date(x).getTime() : NaN);

function data(w) { w.data = w.data || {}; const p = (w.data.pim = w.data.pim || {}); p.source = p.source || {}; p.target = p.target || {}; p.history = p.history || []; return p; }
function hist(p, e) { p.history.push({ at: now(), ...e }); if (p.history.length > 500) p.history = p.history.slice(-500); }

function isActive(rec, t = Date.now()) { return !!rec && rec.state === 'active' && (!rec.until || ms(rec.until) > t); }

/* results of the pim (activate) or pimStatus (read-only) script */
function record(w, side, rows, by) {
  const p = data(w), tab = p[side];
  for (const r of rows || []) {
    if (!r || !r.role) continue;
    const old = tab[r.role] || { role: r.role, uses: {} };
    const rec = { ...old, checkedAt: now() };
    const st = String(r.state || '');
    if (st === 'active' || st === 'activated') {
      const start = r.start || (st === 'activated' ? now() : old.activatedAt) || now();
      const until = r.until || (r.hours ? new Date(ms(start) + Number(r.hours) * 3600e3).toISOString() : old.until);
      const fresh = !isActive(old) || (old.activatedAt && ms(start) - ms(old.activatedAt) > 60e3);
      Object.assign(rec, { state: 'active', eligible: true, activatedAt: start, until, message: '' });
      if (st === 'activated') { rec.requestedAt = now(); rec.by = by; rec.hours = r.hours || rec.hours; }
      if (fresh) { rec.uses = {}; hist(p, { side, role: r.role, event: st === 'activated' ? 'activated' : 'seen active', by, note: until ? `until ${until}` : '' }); }
    } else if (st === 'eligible') {
      if (isActive(old)) hist(p, { side, role: r.role, event: 'ended', by, note: '' });
      Object.assign(rec, { state: 'eligible', eligible: true, until: null });
    } else {
      Object.assign(rec, { state: st || 'unknown', message: r.message || '' });
      if (st === 'pending-approval') rec.requestedAt = now();
      if (st === 'not-eligible') rec.eligible = false;
      hist(p, { side, role: r.role, event: st, by, note: (r.message || '').slice(0, 200) });
    }
    tab[r.role] = rec;
  }
}

/* a step of this kind ran on this side: note it against every role active right now */
function use(w, side, kind, task) {
  if (!task) return; const p = data(w), tab = p[side] || {}, t = Date.now();
  const want = KIND_ROLES[kind] || [];
  for (const rec of Object.values(tab)) {
    if (!isActive(rec, t)) continue;
    if (want.length && !want.includes(rec.role) && rec.role !== 'Global Reader') continue;
    const u = (rec.uses = rec.uses || {})[task.id] || { title: `${task.phaseLabel || ''} ${task.title || task.id}`.trim(), first: now(), n: 0 };
    u.last = now(); u.n++; rec.uses[task.id] = u;
  }
}

/* advice before a step: is a role for this kind active, about to expire, or missing? */
function check(w, side, kind) {
  const tab = data(w)[side] || {}, want = KIND_ROLES[kind] || [], t = Date.now();
  const known = want.map(r => tab[r]).filter(Boolean);
  if (!known.length) return null; // nothing tracked: say nothing (the admin may hold a permanent role)
  const act = known.filter(r => isActive(r, t));
  if (!act.length) return `No ${kind === 'spo' ? 'SharePoint' : 'Exchange'} role is active in PIM for ${side} (${known.map(r => r.role + ': ' + r.state).join(', ')}). Trying to connect anyway.`;
  const soon = act.filter(r => r.until && ms(r.until) - t < 30 * 60e3);
  if (soon.length === act.length) return `PIM role ${soon.map(r => r.role).join(', ')} in ${side} ends in ${Math.max(0, Math.round((ms(soon[0].until) - t) / 60e3))} min. Extend it if this step runs long.`;
  return null;
}

/* what the UI shows */
function view(w) {
  const p = data(w), t = Date.now(), out = { source: [], target: [], history: p.history.slice(-100).reverse() };
  const roles = w.settings?.pim || {};
  for (const side of ['source', 'target']) {
    const names = [...new Set([...(roles[side] || []).filter(Boolean), ...Object.keys(p[side])])];
    out[side] = names.map(role => {
      const r = p[side][role] || { role, state: 'not checked' };
      const active = isActive(r, t), end = r.until ? Math.min(t, ms(r.until)) : t;
      return { role, use: ROLE_USE[role] || '', planned: (roles[side] || []).includes(role), state: active ? 'active' : (r.state === 'active' ? 'expired' : r.state), activatedAt: r.activatedAt || null, until: r.until || null, by: r.by || null, message: r.message || '', checkedAt: r.checkedAt || null,
        minutesActive: r.activatedAt && (active || r.state === 'active') ? Math.max(0, Math.round((end - ms(r.activatedAt)) / 60e3)) : 0,
        minutesLeft: active && r.until ? Math.max(0, Math.round((ms(r.until) - t) / 60e3)) : 0,
        uses: Object.entries(r.uses || {}).map(([id, u]) => ({ task: id, ...u })).sort((a, b) => ms(a.first) - ms(b.first)) };
    });
  }
  return out;
}

module.exports = { ROLE_USE, KIND_ROLES, record, use, check, view, isActive };
