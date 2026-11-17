'use strict';
/* Calendar. Phase events are derived from each wave's T-0 and the hub phase offsets, so moving T-0 moves the whole plan.
   Each event has an assignee (wave.assign[phase] -> wave.owner), a status (from the wave's tasks) and a link.
   Custom events (meetings, change windows, freeze days) live in events.json.
   Reminders: morning list per assignee, end-of-day overdue alert to lead + manager, evening summary to managers.
   ICS: /api/calendar.ics?token=... so Outlook can subscribe (read-only). */
const { addDays, ymdLocal, esc } = require('./util');
const { PHASES } = require('./phases');

function phaseState(w, phaseId) {
  const p = PHASES.find(x => x.id === phaseId); if (!p) return 'pending';
  const st = p.tasks.map(t => ({ t, s: w.tasks?.[t.id]?.state || 'idle' }));
  if (st.some(x => x.s === 'running')) return 'running';
  if (st.some(x => x.s === 'failed')) return 'failed';
  if (st.some(x => x.s === 'waiting')) return 'waiting';
  if (st.every(x => ['done', 'skipped'].includes(x.s) || (x.t.optional && x.s === 'idle'))) return 'done';
  if (st.some(x => ['done', 'skipped'].includes(x.s))) return 'partial';
  return 'pending';
}

function shiftWorkday(ymd, workdaysOnly) {
  if (!workdaysOnly) return ymd;
  const [y, m, d] = ymd.split('-').map(Number), x = new Date(y, m - 1, d), day = x.getDay();
  if (day === 6) return addDays(ymd, -1); if (day === 0) return addDays(ymd, -2); return ymd;
}

function phaseDate(w, hub, pid) { if (w.phaseDates?.[pid]) return w.phaseDates[pid]; if (!w.t0) return null; return shiftWorkday(addDays(w.t0, Number((hub.phases || {})[pid] ?? 0)), hub.schedule?.workdaysOnly); }

function waveEvents(w, hub) {
  if (!w.t0 || w.archived) return [];
  const off = hub.phases || {};
  return PHASES.map(p => {
    const date = phaseDate(w, hub, p.id);
    return { id: `${w.id}:${p.id}`, kind: 'phase', wave: w.id, waveName: w.name, demo: !!w.demo, phase: p.id, label: p.label, title: `${p.label} ${p.title}${p.id === 't0' && w.window?.timeUtc ? ` · cutover ${w.window.timeUtc} UTC` : ''}${w.phaseTeams?.[p.id] ? ` · ${w.phaseTeams[p.id]}` : ''}`, date, team: w.phaseTeams?.[p.id] || null, fromSchedule: !!w.phaseDates?.[p.id], window: w.window?.timeUtc || null,
      assignee: w.assign?.[p.id] || w.owner || null, state: phaseState(w, p.id), batch: `${w.settings.batch}-${w.settings.subBatch}-${w.settings.region}` };
  }).concat(Object.entries(w.milestones || {}).map(([k, date]) => ({ id: `${w.id}:${k}`, kind: 'custom', wave: w.id, waveName: w.name, title: `${k.toUpperCase().replace('T', 'T-')} ${w.name}${w.phaseTeams?.[k] ? ` · ${w.phaseTeams[k]}` : ''}`, date, fromSchedule: true })));
}

function allEvents(store, { from, to, people } = {}) {
  const hub = store.hub(), s = people ? new Set(people) : null;
  let ev = store.listWaves().flatMap(w => waveEvents(w, hub));
  ev = ev.concat(store.events().map(e => ({ ...e, kind: 'custom' })));
  if (from) ev = ev.filter(e => e.date >= from);
  if (to) ev = ev.filter(e => e.date <= to);
  if (s) ev = ev.filter(e => !e.assignee || s.has(e.assignee));
  return ev.sort((a, b) => a.date.localeCompare(b.date) || String(a.label).localeCompare(String(b.label)));
}

function ics(events, hubUrl, name) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const line = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const body = events.map(e => [
    'BEGIN:VEVENT', `UID:${e.id}@one-click-migration`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${e.date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDays(e.date, 1).replace(/-/g, '')}`,
    `SUMMARY:${line(`${e.label || ''} ${e.waveName || e.title}`.trim())}`, `DESCRIPTION:${line(`${e.title}${e.state ? ` (status: ${e.state})` : ''}${hubUrl && e.wave ? `\n${hubUrl}/#/wave/${e.wave}/${e.phase || ''}` : ''}`)}`,
    'BEGIN:VALARM', 'TRIGGER:-PT15H', 'ACTION:DISPLAY', `DESCRIPTION:${line(e.title)}`, 'END:VALARM', 'END:VEVENT'].join('\r\n')).join('\r\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//One-Click Migration//EN', `X-WR-CALNAME:${line(name || 'Migration plan')}`, 'CALSCALE:GREGORIAN', body, 'END:VCALENDAR'].filter(Boolean).join('\r\n') + '\r\n';
}

/* What is due for one person on a day (their phases + overdue ones before it) */
function dueFor(store, pid, day = ymdLocal()) {
  const ev = allEvents(store, { to: day }).filter(e => e.kind === 'phase' && e.assignee === pid && e.state !== 'done');
  return { today: ev.filter(e => e.date === day), overdue: ev.filter(e => e.date < day) };
}

module.exports = { phaseDate, allEvents, waveEvents, phaseState, ics, dueFor, esc };
