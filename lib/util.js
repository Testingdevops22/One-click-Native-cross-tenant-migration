'use strict';
/* Shared helpers: strings, CSV, dates, ids, report names. No dependencies. */
const crypto = require('crypto');

const lc = s => String(s ?? '').trim().toLowerCase();
const local = a => lc(a).split('@')[0];
const id = (n = 6) => crypto.randomBytes(n).toString('hex');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chunk = (arr, n) => { n = Math.max(1, Math.min(n || 1, arr.length || 1)); const out = Array.from({ length: n }, () => []); arr.forEach((x, i) => out[i % n].push(x)); return out.filter(c => c.length); };

/* ---------- dates (hub local time) ---------- */
const ymdLocal = (d = new Date()) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); const x = new Date(y, m - 1, d + n); return ymdLocal(x); };
const daysBetween = (a, b) => { const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number); return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 864e5); };
const compact = ymd => String(ymd || ymdLocal()).replace(/-/g, '');

/* ---------- CSV ---------- */
const csvCell = v => { const s = v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows, cols) => '﻿' + [cols.map(csvCell).join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false; text = String(text || '').replace(/^﻿/, '');
  const delim = (() => { const first = text.split(/\r?\n/)[0] || ''; const c = { ',': 0, ';': 0, '\t': 0 }; for (const ch of first) if (ch in c) c[ch]++; return Object.entries(c).sort((a, b) => b[1] - a[1])[0][1] ? Object.entries(c).sort((a, b) => b[1] - a[1])[0][0] : ','; })();
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === delim) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim()));
}
const csvObjects = text => { const rows = parseCsv(text); if (!rows.length) return { columns: [], rows: [] }; const cols = rows[0].map(x => x.trim()); return { columns: cols, rows: rows.slice(1).map(r => Object.fromEntries(cols.map((c, i) => [c, (r[i] ?? '').trim()]))) }; };

/* ---------- report file names (team nomenclature, editable in config/reports.json) ---------- */
function fillName(pattern, w, extra = {}) {
  const s = w.settings || {};
  const v = { tooling: (s.tooling || '1st').toUpperCase(), batch: s.batch || 'MASS001', sub: s.subBatch || '001', region: (s.region || 'GLOBAL').toUpperCase(), wave: w.name, ...extra, date: compact(extra.date || ymdLocal()) };
  return String(pattern).replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
}
function batchName(w, date) { return fillName('{date}-EXO-{tooling}-{batch}-{sub}-{region}', w, { date: date || w.t0 && addDays(w.t0, -14) }); }

const personalUrl = (host, upn) => `${String(host || '').replace(/\/+$/, '')}/personal/${lc(upn).replace(/[@.]/g, '_')}`;

module.exports = { lc, local, id, esc, sleep, chunk, ymdLocal, addDays, daysBetween, compact, toCsv, parseCsv, csvObjects, csvCell, fillName, batchName, personalUrl };
