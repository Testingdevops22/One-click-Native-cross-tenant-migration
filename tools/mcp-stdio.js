#!/usr/bin/env node
'use strict';
/* Bridge for Claude Desktop: speaks MCP over stdio and forwards every message to the hub's /mcp endpoint.
   claude_desktop_config.json:
   {
     "mcpServers": {
       "one-click-migration": {
         "command": "node",
         "args": ["C:\\Migration\\one-click-migration-v2\\tools\\mcp-stdio.js"],
         "env": { "OC_HUB": "https://jumpbox01.corp.local:4370", "OC_TOKEN": "ocp_...your personal token..." }
       }
     }
   }
   The token is created in the app: AI PM > Connect Claude. It acts as you, with your role. */
const hub = (process.env.OC_HUB || 'http://127.0.0.1:4370').replace(/\/+$/, ''), token = process.env.OC_TOKEN;
if (!token) { process.stderr.write('Set OC_TOKEN (create it in the app: AI PM > Connect Claude)\n'); process.exit(1); }
if (process.env.OC_INSECURE_TLS === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // only for a self-signed lab certificate
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) forward(line); } });
async function forward(line) {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  try {
    const r = await fetch(`${hub}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` }, body: line });
    if (r.status === 202 || msg.id === undefined) return;
    const t = await r.text();
    if (!r.ok) return out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Hub answered ${r.status}: ${t.slice(0, 200)}` } });
    out(JSON.parse(t));
  } catch (e) { if (msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Hub not reachable at ${hub}: ${e.message}` } }); }
}
function out(o) { process.stdout.write(JSON.stringify(o) + '\n'); }
