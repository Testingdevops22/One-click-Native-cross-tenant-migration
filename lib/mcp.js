'use strict';
/* MCP server (Streamable HTTP transport, JSON responses) at POST /mcp.
   Auth: "Authorization: Bearer <personal token>" created in the app (AI PM > Connect Claude). The token acts as that person,
   with their role. Claude Desktop connects through tools/mcp-stdio.js; claude.ai custom connectors need the hub on a public HTTPS URL. */
const { schema } = require('./tools');

const SERVER = { name: 'one-click-migration', version: '2.0.0' };
const INSTRUCTIONS = 'One-Click Migration hub: cross-tenant Exchange Online mailbox and OneDrive migration waves run by phase (T-14 pre-flight + preload, T-10 and T-4 in-progress reports, T-3 business removals, T-0 cutover). Use wave_status / todays_plan / team_status for live state, get_report for rows, search_docs and explain_rule for how-to answers. Be brief and specific; quote user addresses and counts exactly. You cannot run PowerShell or approve gates: tell the engineer which button to press in the app.';

async function handle(msg, me, tools) {
  const ok = result => ({ jsonrpc: '2.0', id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, 'Invalid request');
  if (msg.id === undefined) return null; // notification: nothing to answer
  switch (msg.method) {
    case 'initialize': return ok({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: tools.map(schema) });
    case 'tools/call': {
      const t = tools.find(x => x.name === msg.params?.name); if (!t) return err(-32602, `Unknown tool ${msg.params?.name}`);
      try { const out = await t.run(msg.params?.arguments || {}, me); return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 1) }], structuredContent: Array.isArray(out) ? { items: out } : out }); }
      catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return err(-32601, `Method not found: ${msg.method}`);
  }
}

async function http(body, me, tools) {
  if (Array.isArray(body)) { const out = (await Promise.all(body.map(m => handle(m, me, tools)))).filter(Boolean); return out.length ? out : null; }
  return handle(body, me, tools);
}

module.exports = { http, INSTRUCTIONS, SERVER };
