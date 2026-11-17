'use strict';
/* Alerts.
   Teams: a Workflows (Power Automate) webhook per channel. The old "Incoming Webhook" connectors were switched off in May 2026;
          the Workflows template "Send webhook alerts to a channel" gives a URL that accepts an Adaptive Card.
   Email: Microsoft Graph sendMail, app-only (client credentials) from one sender mailbox. Secret comes from an env var.
   Routing: hub.notify.events maps each event to channels; `to` picks people: 'assignee', 'hierarchy' (assignee + lead + manager), or person ids.
   Every send is logged to notify.jsonl and pushed to the in-app bell, so nothing is lost when a channel is not set up. */
const { esc } = require('./util');
const { writeXlsx } = require('./xlsx');

class Notifier {
  constructor(store, emit) { this.store = store; this.emit = emit; this.token = null; }
  cfg() { return this.store.hub().notify || {}; }

  card({ title, text, facts = [], url, color }) {
    return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', msteams: { width: 'Full' },
      body: [
        { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true, color: color || 'Default' },
        ...(text ? [{ type: 'TextBlock', text, wrap: true, spacing: 'Small' }] : []),
        ...(facts.length ? [{ type: 'FactSet', facts: facts.map(([t, v]) => ({ title: String(t), value: String(v) })) }] : []),
      ],
      actions: url ? [{ type: 'Action.OpenUrl', title: 'Open in One-Click', url }] : [] } }] };
  }

  async teams(channel, msg) {
    const c = this.cfg().teams || {}; const url = (c.webhooks || {})[channel] || (c.webhooks || {}).team;
    if (!c.enabled || !url) return { ok: false, skipped: true, why: 'Teams not configured' };
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.card(msg)) });
    if (!r.ok && r.status !== 202) throw new Error(`Teams webhook answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return { ok: true };
  }

  async graphToken(e) {
    if (this.token && this.token.exp > Date.now() + 60e3) return this.token.value;
    const secret = process.env[e.secretEnv || 'OC_MAIL_SECRET']; if (!secret) throw new Error(`Set the ${e.secretEnv || 'OC_MAIL_SECRET'} environment variable on the hub`);
    const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(e.tenantId)}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: e.clientId, client_secret: secret, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error_description || 'Mail token failed');
    this.token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 }; return this.token.value;
  }
  async email(to, { title, text, facts = [], url, attachments = [] }) {
    const e = this.cfg().email || {};
    if (!e.enabled || !e.sender || !e.clientId || !e.tenantId) return { ok: false, skipped: true, why: 'Email not configured' };
    const rcpt = [...new Set(to.filter(Boolean))]; if (!rcpt.length) return { ok: false, skipped: true, why: 'No recipients with an email address' };
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#14202e"><h2 style="font-size:18px;margin:0 0 8px">${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${facts.length ? `<table style="border-collapse:collapse">${facts.map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0;color:#56677d">${esc(k)}</td><td style="padding:3px 0"><b>${esc(v)}</b></td></tr>`).join('')}</table>` : ''}${url ? `<p><a href="${esc(url)}">Open in One-Click Migration</a></p>` : ''}<p style="color:#8a97a8;font-size:12px">Sent by One-Click Migration</p></div>`;
    const body = { message: { subject: title, body: { contentType: 'HTML', content: html }, toRecipients: rcpt.map(a => ({ emailAddress: { address: a } })),
      attachments: attachments.map(a => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.type, contentBytes: Buffer.from(a.data).toString('base64') })) }, saveToSentItems: true };
    const tok = await this.graphToken(e);
    const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(e.sender)}/sendMail`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`Graph sendMail answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return { ok: true, to: rcpt };
  }

  /* event: key of hub.notify.events; people: resolved person objects; attachments: [{name,type,data}] */
  async send(event, msg, people = [], attachments = []) {
    const channels = (this.cfg().events || {})[event] || [];
    const rec = { at: new Date().toISOString(), event, title: msg.title, text: msg.text, wave: msg.wave || null, to: people.map(p => p.id), results: {} };
    for (const ch of channels) {
      try {
        if (ch === 'teams') rec.results.teams = await this.teams(msg.channel || (/overdue|dailySummary|signIn/.test(event) ? 'managers' : 'team'), msg);
        if (ch === 'email') rec.results.email = await this.email(people.map(p => p.email), { ...msg, attachments });
      } catch (e) { rec.results[ch] = { ok: false, error: e.message }; }
    }
    this.store.append('notify.jsonl', rec);
    this.emit({ type: 'notify', rec });
    const sent = Object.entries(rec.results).filter(([, v]) => v.ok).map(([k]) => k);
    rec.summary = sent.length ? `Sent by ${sent.join(' + ')}` : (channels.length ? 'Shown in the app (channels not configured or failed)' : 'Shown in the app');
    return rec;
  }

  attachment(rep, fileName) { return { name: fileName.replace(/\.csv$/i, '.xlsx'), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: writeXlsx([{ name: rep.title, columns: rep.columns, rows: rep.rows }]) }; }
}

module.exports = { Notifier };
