'use strict';
/* Hub sign-in.
   mode 'entra': OpenID Connect against Microsoft Entra ID (authorization code + PKCE). The ID token signature is checked
                 against the tenant's published keys (JWKS), plus issuer, audience, expiry and nonce.
                 Roles come from the token's app roles (Migration.Manager / Migration.Lead / Migration.Engineer) when present,
                 otherwise from the team tree (people.json). Unknown people sign in as engineers with no lead until a manager places them.
   mode 'demo':  pick a person from the demo team. No Microsoft call.
   Sessions: random 32-byte id in an HttpOnly cookie; only its SHA-256 is stored.
   Personal access tokens (for Claude / MCP): shown once, stored hashed. */
const crypto = require('crypto');

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

class Auth {
  constructor(store) {
    this.store = store; this.pending = new Map(Object.entries(store.readJson('auth-pending.json', {}))); this.jwks = null; this.jwksAt = 0;
    this.sessions = new Map(Object.entries(store.readJson('sessions.json', {})));
    this.ROLE_FROM_CLAIM = { 'Migration.Manager': 'manager', 'Migration.Lead': 'lead', 'Migration.Engineer': 'engineer' };
  }
  cfg() { return this.store.hub().auth || {}; }
  persist() { const now = Date.now(); for (const [k, v] of this.sessions) if (v.exp < now) this.sessions.delete(k); this.store.writeJson('sessions.json', Object.fromEntries(this.sessions)); }

  /* ---- sessions ---- */
  createSession(person, meta = {}) { const raw = crypto.randomBytes(32).toString('hex'); this.sessions.set(sha(raw), { pid: person.id, exp: Date.now() + 12 * 3600e3, at: new Date().toISOString(), ...meta }); this.persist(); return raw; }
  cookie(req) { const m = /(?:^|;\s*)oc_sid=([a-f0-9]{64})/.exec(req.headers.cookie || ''); return m ? m[1] : null; }
  fromRequest(req) {
    const raw = this.cookie(req); if (raw) { const s = this.sessions.get(sha(raw)); if (s && s.exp > Date.now()) { const p = this.store.person(s.pid); if (p && !p.disabled) return { person: p, via: 'cookie', sid: sha(raw) }; } }
    const bearer = /^Bearer\s+(\S+)/i.exec(req.headers.authorization || '')?.[1];
    if (bearer) { const h = sha(bearer); const p = this.store.people().find(x => (x.tokens || []).some(t => t.hash === h)); if (p && !p.disabled) { const t = p.tokens.find(t => t.hash === h); return { person: p, via: 'token', kind: t.kind || 'mcp' }; } }
    return null;
  }
  end(req) { const raw = this.cookie(req); if (raw) { this.sessions.delete(sha(raw)); this.persist(); } }
  setCookie(res, raw, secure) { res.setHeader('Set-Cookie', `oc_sid=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${12 * 3600}${secure ? '; Secure' : ''}`); }
  clearCookie(res) { res.setHeader('Set-Cookie', 'oc_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); }

  /* ---- personal access tokens (Claude / MCP) ---- */
  newToken(pid, label, kind = 'mcp') { const raw = 'ocp_' + crypto.randomBytes(24).toString('hex'); const all = this.store.people(); const p = all.find(x => x.id === pid); p.tokens = [...(p.tokens || []), { id: crypto.randomBytes(4).toString('hex'), kind, label: label || 'Claude', hash: sha(raw), at: new Date().toISOString() }]; this.store.savePeople(all); return raw; }
  revokeToken(pid, tid) { const all = this.store.people(); const p = all.find(x => x.id === pid); p.tokens = (p.tokens || []).filter(t => t.id !== tid); this.store.savePeople(all); }

  /* ---- Entra ID (OIDC) ---- */
  authority() { const c = this.cfg(); return `https://login.microsoftonline.com/${encodeURIComponent(c.tenantId || 'organizations')}`; }
  loginUrl(redirectUri) {
    const c = this.cfg(); if (!c.clientId || !c.tenantId) throw new Error('Microsoft sign-in is not configured. Set auth.tenantId and auth.clientId in Settings (or data/hub.json).');
    const state = b64u(crypto.randomBytes(18)), nonce = b64u(crypto.randomBytes(18)), verifier = b64u(crypto.randomBytes(32));
    const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    this.pending.set(state, { nonce, verifier, redirectUri, at: Date.now() });
    for (const [k, v] of this.pending) if (Date.now() - v.at > 15 * 60e3) this.pending.delete(k);
    this.savePending();   /* kept on disk so a hub restart in the middle of a sign-in does not break it */
    const q = new URLSearchParams({ client_id: c.clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    return `${this.authority()}/oauth2/v2.0/authorize?${q}`;
  }
  savePending() { try { this.store.writeJson('auth-pending.json', Object.fromEntries(this.pending)); } catch { } }
  async keys() {
    if (this.jwks && Date.now() - this.jwksAt < 6 * 3600e3) return this.jwks;
    const r = await fetch(`${this.authority()}/discovery/v2.0/keys`); if (!r.ok) throw new Error('Could not load Microsoft signing keys');
    this.jwks = (await r.json()).keys; this.jwksAt = Date.now(); return this.jwks;
  }
  async verifyIdToken(tok, nonce) {
    const c = this.cfg(); const [h, p, s] = String(tok).split('.'); if (!s) throw new Error('Malformed ID token');
    const head = JSON.parse(fromB64u(h)), claims = JSON.parse(fromB64u(p));
    if (head.alg !== 'RS256') throw new Error('Unexpected token algorithm');
    let jwk = (await this.keys()).find(k => k.kid === head.kid);
    if (!jwk) { this.jwks = null; jwk = (await this.keys()).find(k => k.kid === head.kid); }
    if (!jwk) throw new Error('Token signing key not found');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' }), fromB64u(s));
    if (!ok) throw new Error('ID token signature is not valid');
    const now = Date.now() / 1000;
    if (claims.aud !== c.clientId) throw new Error('ID token audience does not match this app');
    if (claims.tid !== c.tenantId && !/^(organizations|common)$/.test(c.tenantId)) throw new Error('Signed in from another tenant');
    if (!String(claims.iss || '').startsWith('https://login.microsoftonline.com/')) throw new Error('Unexpected token issuer');
    if (claims.exp < now - 120 || claims.nbf > now + 120) throw new Error('ID token expired');
    if (claims.nonce !== nonce) throw new Error('Sign-in nonce mismatch, try again');
    return claims;
  }
  async callback(query) {
    const c = this.cfg(); const st = this.pending.get(query.state); if (st) { this.pending.delete(query.state); this.savePending(); }
    if (query.error) throw new Error(`${query.error}: ${query.error_description || ''}`);
    if (!st) { const e = new Error('This sign-in link was already used or is too old (the page was reloaded, opened twice, or took longer than 15 minutes). Start again from the hub.'); e.code = 'STATE'; throw e; }
    const body = new URLSearchParams({ client_id: c.clientId, grant_type: 'authorization_code', code: query.code, redirect_uri: st.redirectUri, code_verifier: st.verifier, scope: 'openid profile email' });
    const secret = process.env[c.secretEnv || 'OC_AUTH_SECRET']; if (secret) body.set('client_secret', secret);
    const r = await fetch(`${this.authority()}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json(); if (!r.ok) throw new Error(j.error_description || j.error || 'Token request failed');
    const claims = await this.verifyIdToken(j.id_token, st.nonce);
    const email = String(claims.preferred_username || claims.email || claims.upn || '').toLowerCase();
    const claimRoles = (claims.roles || []).map(r => this.ROLE_FROM_CLAIM[r]).filter(Boolean);
    const rank = { manager: 3, lead: 2, engineer: 1 };
    const all = this.store.people();
    let existing = all.find(x => x.oid === claims.oid) || all.find(x => (x.email || '').toLowerCase() === email);
    /* first sign-in of a team member whose email was not filled in yet: match on the full name, only if exactly one such person */
    if (!existing && claims.name) { const nm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); const c = all.filter(x => !x.oid && (!x.email || /@demo\.local$/i.test(x.email)) && nm(x.name) === nm(claims.name)); if (c.length === 1) existing = c[0]; }
    if (existing?.disabled) throw new Error('Your account is disabled in the migration hub. Ask your manager.');
    if (!existing && all.length && !this.cfg().allowNewPeople) throw new Error(`${email || claims.name} is not on the migration team yet. Ask your manager or lead to add your email on the Team page, then sign in again.`);
    const role = claimRoles.sort((a, b) => rank[b] - rank[a])[0] || existing?.role || (all.length ? 'engineer' : 'manager');
    const person = this.store.upsertPerson({ id: existing?.id || claims.oid, oid: claims.oid, email, name: claims.name || email, role, lastSignIn: new Date().toISOString() });
    return person;
  }
}

module.exports = { Auth, sha };
