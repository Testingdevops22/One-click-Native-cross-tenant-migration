'use strict';
/* Calendar import: the programme schedule the client sends (Excel or CSV) -> wave dates.
   Flexible: finds the header row, a batch column (Batch / Wave / MASS...), optional region and sub-batch columns, and date columns:
   a T-0 / cutover / migration date column, and optional per-phase columns (T-14, T-10, T-4, T-3, T-1, T-0).
   Each row becomes: update the matching wave(s) (T-0 and per-phase date overrides), or create a placeholder wave, or a calendar event
   when the row has a date and a title but no batch. Nothing is applied until the person confirms the preview. */
const { readXlsx } = require('./xlsx');
const { parseCsv, lc } = require('./util');

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');
function toYmd(v, fmt = 'auto') {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  const s = String(v).trim(); let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if ((m = /^(\d{1,2})[-\s/.]([A-Za-z]{3,9})[-\s/.,]*(\d{2,4})/.exec(s)) && MON[m[2].slice(0, 4).toLowerCase()] || MON[(m || [])[2]?.slice(0, 3).toLowerCase()]) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${pad(MON[m[2].slice(0, 3).toLowerCase()])}-${pad(m[1])}`; }
  if ((m = /^([A-Za-z]{3,9})[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{2,4})/.exec(s)) && MON[m[1].slice(0, 3).toLowerCase()]) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${pad(MON[m[1].slice(0, 3).toLowerCase()])}-${pad(m[2])}`; }
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s))) { let [a, b] = [Number(m[1]), Number(m[2])]; const y = m[3].length === 2 ? '20' + m[3] : m[3];
    let dd, mm; if (fmt === 'mdy') { mm = a; dd = b; } else if (fmt === 'dmy') { dd = a; mm = b; } else if (a > 12) { dd = a; mm = b; } else if (b > 12) { mm = a; dd = b; } else { dd = a; mm = b; }
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null; return `${y}-${pad(mm)}-${pad(dd)}`; }
  return null;
}

/* phase columns. T-0 is matched on its own first, so a "Cutovers" or "Date" column never shadows an explicit T-0 column.
   A trailing team code (e.g. "T-14 DG", "T-10 MF") is kept as the team that owns that phase. */
const PHASE_COL = [[/^t\s*-?\s*14\b/i, 't14'], [/^t\s*-?\s*10\b/i, 't10'], [/^t\s*-?\s*4\b/i, 't4'], [/^t\s*-?\s*3\b/i, 't3'], [/^t\s*-?\s*2\b/i, 't2'], [/^t\s*-?\s*1\b/i, 't1'], [/^t\s*-?\s*0\b|^t0\b/i, 't0']];
const T0_ALT = /cut\s*-?over|go[\s-]*live|migration\s*date|mig\s*date/i;
const STATUS = /^(completed?|done|cancell?ed|ongoing|in[\s-]*progress|delayed|submitted|planned|scheduled|on[\s-]*hold|postponed|moved)$/i;

function tables(file) {
  if (file.xlsx) return readXlsx(Buffer.from(file.xlsx, 'base64'));
  return [{ name: 'CSV', rows: parseCsv(file.csv) }];
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const normStatus = s => { s = lc(s).trim(); if (!s) return ''; if (/cancel/.test(s)) return 'cancelled'; if (/complete|done/.test(s)) return 'completed'; if (/delay|postpon|hold|moved/.test(s)) return 'delayed'; if (/ongoing|progress/.test(s)) return 'ongoing'; if (/submit/.test(s)) return 'submitted'; return s; };

function parse(file, { dateFormat = 'auto' } = {}) {
  const out = []; let ambiguous = 0; const teams = {};
  for (const sh of tables(file)) {
    const hi = sh.rows.findIndex(r => r.some(c => /^(batch|wave|mass)/i.test(String(c).trim())) && r.some(c => PHASE_COL.some(([re]) => re.test(String(c).trim())) || /date|cut\s*-?over/i.test(String(c))));
    if (hi < 0) continue;
    /* legend above the header, e.g. "DG - Data Governance Team" */
    for (const r of sh.rows.slice(0, hi)) for (const c of r) { const m = /^([A-Z]{2,5})\s*[-:–]\s*(.{3,60})$/.exec(String(c).trim()); if (m) teams[m[1]] = m[2].trim(); }
    const above = hi > 0 ? sh.rows[hi - 1] : [];
    const head = sh.rows[hi].map((c, i) => String(c).trim() || String(above[i] || '').trim());
    const idx = re => head.findIndex(h => re.test(h));
    const iBatch = idx(/^(batch|wave|batch\s*name|batch\s*id|mass)/i), iRegion = idx(/region|window|geo/i), iSub = idx(/sub[\s-]*batch/i), iTitle = idx(/^(title|activity|event|description|task)$/i), iNotes = idx(/note|comment|remark/i);
    const phaseIdx = {}, phaseTeam = {};
    head.forEach((h, i) => { for (const [re, k] of PHASE_COL) if (re.test(h) && phaseIdx[k] == null) { phaseIdx[k] = i; const t = /\b([A-Z]{2,5})\s*$/.exec(h.replace(/^t\s*-?\s*\d+/i, '').trim()); if (t) phaseTeam[k] = t[1]; break; } });
    const data = sh.rows.slice(hi + 1);
    let iStatus = idx(/status/i); if (iStatus < 0) { let best = -1, n = 0; head.forEach((_, i) => { const c = data.filter(r => STATUS.test(String(r[i] || '').trim())).length; if (c > n) { n = c; best = i; } }); if (n >= 3) iStatus = best; }
    /* the day / cutover date column: explicit "Cutover"/"Date" header, else the unnamed column holding the most dates */
    const used = new Set([...Object.values(phaseIdx), iBatch, iStatus]);
    let iDay = head.findIndex((h, i) => !used.has(i) && (T0_ALT.test(h) || /^date$/i.test(h)) && data.some(r => toYmd(r[i], dateFormat)));
    if (iDay < 0) { let best = -1, n = 0; head.forEach((_, i) => { if (used.has(i)) return; const c = data.filter(r => toYmd(r[i], dateFormat)).length; if (c > n) { n = c; best = i; } }); if (n >= 3) iDay = best; }
    const iCount = head.findIndex((h, i) => !used.has(i) && i !== iDay && (/users|count|mailbox|volume/i.test(h) || /^\d+$/.test(h)) && data.filter(r => typeof r[i] === 'number' && r[i] < 20000).length >= 3);
    for (const r of data) {
      const dates = {};
      for (const k of Object.keys(phaseIdx)) { const v = r[phaseIdx[k]]; const d = toYmd(v, dateFormat); if (d) dates[k] = d; if (typeof v === 'string' && /^\d{1,2}[/.-]\d{1,2}[/.-]/.test(v) && dateFormat === 'auto') { const [a, b] = v.split(/[/.-]/).map(Number); if (a <= 12 && b <= 12) ambiguous++; } }
      const dayDate = iDay >= 0 ? toYmd(r[iDay], dateFormat) : null;
      if (!dates.t0 && dayDate) dates.t0 = dayDate;
      const batchCell = iBatch >= 0 ? String(r[iBatch] || '').trim() : '';
      const m = /(MASS\d+)(?:[-\s_]*(\d{3})\b)?(?:[-\s_]*(INDIA|EU|AMERICAS|APAC|EMEA|GLOBAL))?/i.exec(batchCell);
      const region = (iRegion >= 0 ? String(r[iRegion] || '') : '').toUpperCase().match(/INDIA|EU|AMERICAS|APAC|EMEA|GLOBAL|WINDOW\s*\d/)?.[0] || (m?.[3] || '').toUpperCase();
      const extra = m ? batchCell.replace(m[0], '').replace(/^[\s,\-–:]+|[\s,\-–:]+$/g, '').replace(/\s*\n\s*/g, ' · ').trim() : '';
      let status = normStatus(iStatus >= 0 ? r[iStatus] : ''); if (/cancel/i.test(batchCell)) status = 'cancelled';
      const notes = [iNotes >= 0 ? String(r[iNotes] || '') : '', extra, iCount >= 0 && typeof r[iCount] === 'number' ? `${r[iCount]} users planned` : ''].filter(Boolean).join(' · ');
      const row = { sheet: sh.name, batch: m ? m[1].toUpperCase() : '', sub: (iSub >= 0 ? String(r[iSub] || '').padStart(3, '0') : '') || m?.[2] || '', region, dates, status, teams: phaseTeam, title: iTitle >= 0 ? String(r[iTitle] || '') : (m ? '' : batchCell.replace(/\s*\n\s*/g, ' · ')), notes };
      if (!Object.keys(row.dates).length) continue;
      if (!row.batch && !row.title) continue;
      out.push(row);
    }
  }
  return { rows: out, ambiguous, teams };
}

/* match rows to waves. actions: update | create | event | skip (with a reason).
   A batch listed more than once (cancelled, then moved) is taken from its last row that is not cancelled.
   Rows dated in the past are skipped unless includePast is set, so an old schedule never drags live waves backwards. The seeded sample waves are never matched (simulated waves made from a batch list are). */
function preview(store, file, opts = {}) {
  const { rows, ambiguous, teams } = parse(file, opts);
  const waves = store.listWaves().filter(w => !w.archived && !(w.demo && !w.programme)); const td = today();
  const key = r => `${r.batch}|${r.sub}|${r.region}`;
  const lastLive = {}; rows.forEach((r, i) => { if (r.batch && r.status !== 'cancelled') lastLive[key(r)] = i; });
  const acts = rows.map((r, i) => {
    const date = r.dates.t0 || Object.values(r.dates)[0]; const past = date < td;
    if (!r.batch) return past && !opts.includePast ? { ...r, action: 'skip', reason: 'in the past', label: r.title, date } : { ...r, action: 'event', label: r.title, date };
    if (r.status === 'cancelled') return { ...r, action: 'skip', reason: lastLive[key(r)] != null ? 'cancelled, rescheduled later in the sheet' : 'cancelled' };
    if (lastLive[key(r)] !== i) return { ...r, action: 'skip', reason: 'superseded by a later row' };
    const hits = waves.filter(w => lc(w.settings.batch) === lc(r.batch) && (!r.sub || w.settings.subBatch === r.sub) && (!r.region || /WINDOW/.test(r.region) || lc(w.settings.region) === lc(r.region)));
    if (hits.length && past && !opts.includePast) return { ...r, action: 'skip', reason: `T-0 ${date} is in the past (tick “Include rows in the past” to move ${hits.length} wave${hits.length > 1 ? 's' : ''})`, waves: hits.map(w => ({ id: w.id, name: w.name, t0: w.t0 })) };
    if (hits.length) return { ...r, action: 'update', waves: hits.map(w => ({ id: w.id, name: w.name, t0: w.t0 })) };
    if (past && !opts.includePast) return { ...r, action: 'skip', reason: r.status === 'completed' ? 'completed, not in the hub' : 'in the past, not in the hub' };
    return { ...r, action: 'create', waves: [] };
  });
  const count = a => acts.filter(x => x.action === a).length;
  return { rows: acts, ambiguous, teams, summary: { update: count('update'), create: count('create'), event: count('event'), skip: count('skip') } };
}

module.exports = { parse, preview, toYmd };
