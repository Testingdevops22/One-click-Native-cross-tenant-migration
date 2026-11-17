'use strict';
/* Knowledge base for the AI PM and the "Ask the docs" search.
   Drop files into the docs folder (OC_DOCS, default ./docs): .md .txt .html .csv .json .ps1 .docx .xlsx (PDF: save as .docx or .txt first).
   Files are split into passages and ranked with BM25. Reloads automatically when the folder changes. */
const fs = require('fs'), path = require('path');
const { docxText, xlsxText } = require('./xlsx');

const STOP = new Set('a an and are as at be by can do does for from has have how i if in into is it its me my no not of on or our so than that the their them then there these they this to was we what when where which who why will with you your'.split(' '));
const tok = s => String(s).toLowerCase().replace(/[^a-z0-9@.\-_ ]+/g, ' ').split(/\s+/).filter(t => t.length > 1 && !STOP.has(t));

class Docs {
  constructor(dir) { this.dir = path.resolve(dir); fs.mkdirSync(this.dir, { recursive: true }); this.sig = ''; this.passages = []; }
  list() { const out = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(md|txt|html?|csv|json|ps1|docx|xlsx)$/i.test(e.name)) { const st = fs.statSync(f); out.push({ file: path.relative(this.dir, f).replace(/\\/g, '/'), bytes: st.size, at: st.mtime.toISOString() }); } } }; walk(this.dir); return out; }
  text(f) {
    const full = path.join(this.dir, f), ext = path.extname(f).toLowerCase();
    try {
      if (ext === '.docx') return docxText(fs.readFileSync(full));
      if (ext === '.xlsx') return xlsxText(fs.readFileSync(full));
      const t = fs.readFileSync(full, 'utf8');
      return /\.html?$/.test(ext) ? t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&') : t;
    } catch { return ''; }
  }
  load() {
    const files = this.list(), sig = files.map(f => f.file + f.at + f.bytes).join('|');
    if (sig === this.sig) return; this.sig = sig; this.passages = [];
    for (const f of files) {
      const text = this.text(f.file).replace(/\r/g, ''); let head = '';
      const blocks = text.split(/\n(?=#{1,4} )|\n{2,}/);
      let buf = '';
      const flush = () => { const t = buf.trim(); if (t.length > 20) this.passages.push({ file: f.file, head, text: t.slice(0, 1600), toks: tok(head + ' ' + t) }); buf = ''; };
      for (const b of blocks) { const h = /^#{1,4} (.+)/.exec(b); if (h) { flush(); head = h[1].trim(); } buf += b + '\n\n'; if (buf.length > 900) flush(); }
      flush();
    }
    const N = this.passages.length || 1, df = new Map();
    for (const p of this.passages) for (const t of new Set(p.toks)) df.set(t, (df.get(t) || 0) + 1);
    this.idf = t => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
    this.avg = this.passages.reduce((a, p) => a + p.toks.length, 0) / N;
  }
  search(q, k = 5) {
    this.load(); const qt = tok(q); if (!qt.length) return [];
    const k1 = 1.4, b = 0.75;
    return this.passages.map(p => { const tf = new Map(); for (const t of p.toks) tf.set(t, (tf.get(t) || 0) + 1);
      let s = 0; for (const t of qt) { const f = tf.get(t) || 0; if (f) s += this.idf(t) * (f * (k1 + 1)) / (f + k1 * (1 - b + b * p.toks.length / this.avg)); }
      if (p.head && qt.some(t => p.head.toLowerCase().includes(t))) s *= 1.3; return { s, p }; })
      .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).map(x => ({ file: x.p.file, heading: x.p.head, score: Number(x.s.toFixed(2)), text: x.p.text }));
  }
}

module.exports = { Docs };
