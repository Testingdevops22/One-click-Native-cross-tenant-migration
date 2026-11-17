'use strict';
/* Microsoft sign-in (OIDC) test with a simulated Entra ID: signs real RS256 ID tokens with a local key,
   then checks the hub accepts the right ones, matches team members, and refuses everyone else. */
const assert = require('assert'), crypto = require('crypto');
const { Auth } = require('../lib/auth');
const TENANT = '11111111-2222-3333-4444-555555555555', CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig' };
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
function idToken(claims, key = privateKey) { const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })), p = b64u(JSON.stringify(claims)); return `${h}.${p}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key))}`; }
let people = [
  { id: 'pm-anshul', name: 'Anshul Khare', role: 'manager', email: '' },
  { id: 'eng-rohit', name: 'Rohit', role: 'engineer', parent: 'se-priyanshu', email: 'rohit@client.com' },
  { id: 'eng-julie', name: 'Julie', role: 'engineer', email: 'julie@demo.local' },
  { id: 'eng-off', name: 'Gone', role: 'engineer', email: 'gone@client.com', disabled: true },
];
const store = { hub: () => ({ auth: { mode: 'entra', tenantId: TENANT, clientId: CLIENT } }), readJson: () => ({}), writeJson: () => { }, people: () => people, savePeople: p => { people = p; },
  upsertPerson(p) { const i = people.findIndex(x => x.id === p.id); if (i >= 0) people[i] = { ...people[i], ...p }; else people.push(p); return people[i >= 0 ? i : people.length - 1]; } };
let next = null;
global.fetch = async (url, opt) => {
  if (/discovery\/v2\.0\/keys/.test(url)) return { ok: true, json: async () => ({ keys: [jwk] }) };
  if (/oauth2\/v2\.0\/token/.test(url)) { const body = new URLSearchParams(opt.body); assert.ok(body.get('code_verifier'), 'PKCE verifier sent'); return { ok: true, json: async () => ({ id_token: next(body) }) }; }
  throw new Error('unexpected ' + url);
};
const auth = new Auth(store);
async function signIn(claims, opts = {}) {
  const url = new URL(auth.loginUrl('https://hub:4370/auth/callback')); const state = url.searchParams.get('state'), nonce = url.searchParams.get('nonce');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  next = () => idToken({ aud: CLIENT, tid: TENANT, iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, exp: Date.now() / 1000 + 3600, nbf: Date.now() / 1000 - 10, nonce: opts.badNonce ? 'x' : nonce, ...claims }, opts.key);
  return auth.callback({ state, code: 'c' });
}
(async () => {
  let p = await signIn({ oid: 'o-rohit', preferred_username: 'Rohit@Client.com', name: 'Rohit Sharma' }); assert.equal(p.id, 'eng-rohit'); assert.equal(p.role, 'engineer'); console.log('ok  email match -> Rohit, engineer');
  p = await signIn({ oid: 'o-anshul', preferred_username: 'anshul.k@client.com', name: 'Anshul  Khare' }); assert.equal(p.id, 'pm-anshul'); assert.equal(p.role, 'manager'); assert.equal(p.email, 'anshul.k@client.com'); console.log('ok  first sign-in, no email on file -> matched by full name, email saved');
  p = await signIn({ oid: 'o-anshul', preferred_username: 'anshul.k@client.com', name: 'Anshul Khare' }); assert.equal(p.id, 'pm-anshul'); console.log('ok  second sign-in matched by object id');
  p = await signIn({ oid: 'o-julie', preferred_username: 'julie.m@client.com', name: 'Julie', roles: ['Migration.Lead'] }); assert.equal(p.id, 'eng-julie'); assert.equal(p.role, 'lead'); console.log('ok  app role Migration.Lead from the token wins');
  await assert.rejects(signIn({ oid: 'o-x', preferred_username: 'stranger@client.com', name: 'Stranger' }), /not on the migration team/); console.log('ok  unknown person refused');
  await assert.rejects(signIn({ oid: 'o-g', preferred_username: 'gone@client.com', name: 'Gone' }), /disabled/); console.log('ok  disabled person refused');
  await assert.rejects(signIn({ oid: 'o-r', preferred_username: 'rohit@client.com', name: 'R' }, { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }), /signature/); console.log('ok  forged token refused');
  await assert.rejects(signIn({ oid: 'o-r', preferred_username: 'rohit@client.com', name: 'R' }, { badNonce: true }), /nonce/); console.log('ok  replayed token (nonce) refused');
  await assert.rejects(signIn({ oid: 'o-r', preferred_username: 'rohit@client.com', name: 'R', tid: '99999999-2222-3333-4444-555555555555' }), /another tenant/); console.log('ok  token from another tenant refused');
  await assert.rejects(signIn({ oid: 'o-r', preferred_username: 'rohit@client.com', name: 'R', aud: 'other-app' }), /audience/); console.log('ok  token for another app refused');
  console.log('\nAll sign-in checks passed.');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
