'use strict';
/* Master batch list -> sub-batches (waves).
   Input: the client's batch list, CSV or Excel, e.g. CLIENT-MASS046-1st.csv with
     S-ExternalDirectoryObjectID, S-UserPrincipalName, S-Mail, S-DisplayName, T-ExternalDirectoryObjectID, T-UserPrincipalName,
     T-Mail, T-DisplayName, Country, UTC time at 19:00 local, Batch, Migration Type, Migration Window
   Users are grouped by migration window (else by region / country), then cut into sub-batches (config/batching.json).
   A window label like "Mig Window 1 13:30 UTC @ T-1" gives the cutover time (13:30 UTC) and day (one day before the programme T-0). */
const fs = require('fs'), path = require('path');
const { csvObjects, lc, addDays } = require('./util');
const { readXlsx } = require('./xlsx');

function cfg(root) { try { return JSON.parse(fs.readFileSync(path.join(root, 'config', 'batching.json'), 'utf8')); } catch { return { batchSize: 250, overflowMax: 300, windows: [], countryRegion: {} }; } }

function tableFrom(file) {
  if (file.xlsx) { const sh = readXlsx(Buffer.from(file.xlsx, 'base64')).find(s => s.rows.length > 1); if (!sh) throw new Error('The workbook has no data'); const hi = sh.rows.findIndex(r => r.some(c => /userprincipalname|upn/i.test(String(c)))); const h = sh.rows[Math.max(0, hi)].map(String); return { columns: h, rows: sh.rows.slice(Math.max(0, hi) + 1).map(r => Object.fromEntries(h.map((c, i) => [c, String(r[i] ?? '').trim()]))) }; }
  return csvObjects(file.csv);
}

function parseMaster(file) {
  const { columns, rows } = tableFrom(file);
  const norm = c => lc(c).replace(/[\s_]/g, ''), find = (...ks) => columns.find(c => ks.includes(norm(c)));
  const C = {
    sId: find('s-externaldirectoryobjectid', 's-objectid'), s: find('s-userprincipalname', 'sourceupn', 'sourceuserprincipalname'), sMail: find('s-mail', 's-primarysmtp', 's-primarysmtpaddress', 'sourceemail'), sName: find('s-displayname', 'displayname'),
    tId: find('t-externaldirectoryobjectid', 't-objectid'), t: find('t-userprincipalname', 'targetupn', 'targetuserprincipalname'), tMail: find('t-mail', 't-primarysmtp', 't-primarysmtpaddress', 'targetemail'), tName: find('t-displayname'),
    country: find('country'), local: columns.find(c => /utc time/i.test(c)), batch: find('batch'), type: find('migrationtype'), window: find('migrationwindow', 'window'), region: find('region'), sub: find('subbatch', 'sub-batch'),
  };
  if (!C.s || !C.t) throw new Error('Need S-UserPrincipalName and T-UserPrincipalName columns. Found: ' + columns.join(', '));
  const users = rows.map(r => ({ s: r[C.s], t: r[C.t], sSmtp: C.sMail ? r[C.sMail] : '', tSmtp: C.tMail ? r[C.tMail] : '', name: C.sName ? r[C.sName] : '', tName: C.tName ? r[C.tName] : '', sId: C.sId ? r[C.sId] : '', tId: C.tId ? r[C.tId] : '',
    country: C.country ? r[C.country] : '', localTime: C.local ? r[C.local] : '', batch: C.batch ? r[C.batch] : '', type: C.type ? r[C.type] : '', window: C.window ? r[C.window] : '', region: C.region ? r[C.region] : '', sub: C.sub ? r[C.sub] : '' })).filter(u => u.s || u.t);
  return { users, columns: C };
}

function windowInfo(label) {
  const time = (/(\d{1,2}:\d{2})\s*UTC/i.exec(label || '') || [])[1] || null, off = /@\s*T\s*([-+]\s*\d+)/i.exec(label || ''), n = (/Window\s*(\d+)/i.exec(label || '') || [])[1];
  return { timeUtc: time, dayOffset: off ? Number(off[1].replace(/\s/g, '')) : 0, number: n ? Number(n) : null };
}

/* plan: [{ key, batch, sub, region, window, label, timeUtc, dayOffset, users: [...] }] */
function plan(root, users, opts = {}) {
  const c = cfg(root), size = Number(opts.batchSize || c.batchSize || 250), over = Number(c.overflowMax || 300);
  const regionOf = u => { if (u.region) return u.region.toUpperCase(); const w = (c.windows || []).find(x => u.window && lc(u.window).includes(lc(x.match))); if (w) return w.region; return c.countryRegion?.[lc(u.country)] || 'GLOBAL'; };
  const groups = new Map();
  for (const u of users) { const k = `${u.batch || opts.batch || 'MASS'}|${u.window || ''}|${regionOf(u)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
  const out = []; const subCounter = new Map();
  const order = [...groups.keys()].sort((a, b) => (windowInfo(a.split('|')[1]).number || 9) - (windowInfo(b.split('|')[1]).number || 9));
  for (const k of order) {
    const [batch, window, region] = k.split('|'), list = groups.get(k), wi = windowInfo(window);
    const parts = []; for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size));
    if (parts.length > 1 && parts[parts.length - 1].length <= over - size) { const last = parts.pop(); parts[parts.length - 1] = parts[parts.length - 1].concat(last); }
    for (const p of parts) { const n = (subCounter.get(batch) || 0) + 1; subCounter.set(batch, n); const sub = String(n).padStart(3, '0');
      out.push({ key: `${batch}-${sub}-${region}`, batch, sub, region, window, label: (c.windows || []).find(x => window && lc(window).includes(lc(x.match)))?.label || '', timeUtc: wi.timeUtc, dayOffset: wi.dayOffset, users: p.map(u => ({ ...u, region })) }); }
  }
  return out;
}

const waveT0 = (programmeT0, p) => programmeT0 ? addDays(programmeT0, p.dayOffset || 0) : null;

module.exports = { parseMaster, plan, windowInfo, waveT0, cfg };
