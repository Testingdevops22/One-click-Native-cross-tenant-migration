'use strict';
/* Parses every PowerShell body the hub can send (lib/ps.js) and every .ps1 in the repo with the real PowerShell parser. */
const { spawnSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const PS = require('../lib/ps'); const ROOT = path.join(__dirname, '..');
const pwsh = ['pwsh', '/opt/pwsh/pwsh', '/usr/bin/pwsh'].find(c => { try { return spawnSync(c, ['-v']).status === 0; } catch { return false; } });
if (!pwsh) { console.log('skip: PowerShell 7 not installed'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-ps-')); const files = [];
for (const [k, v] of Object.entries(PS)) { if (k === 'wrap') continue; let body = v; if (typeof v === 'function') { try { body = v({}); } catch { continue; } } if (typeof body !== 'string') continue; const f = path.join(dir, `${k}.ps1`); fs.writeFileSync(f, PS.wrap({}, body)); files.push(f); }
const walk = d => { for (const n of fs.readdirSync(d)) { if (/^(node_modules|\.git|runtime|data.*)$/.test(n)) continue; const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else if (/\.ps1$/.test(n)) files.push(f); } }; walk(ROOT);
const script = `$bad = 0; foreach ($f in $args) { $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$null, [ref]$e); if ($e) { $bad++; Write-Output "FAIL $f"; $e | ForEach-Object { Write-Output ("   " + $_.Message + " line " + $_.Extent.StartLineNumber) } } }; Write-Output "parsed $($args.Count) files, $bad with errors"; exit $bad`;
const runner = path.join(dir, '_parse.ps1'); fs.writeFileSync(runner, script);
const r = spawnSync(pwsh, ['-NoProfile', '-File', runner, ...files], { encoding: 'utf8' });
console.log(r.stdout.trim()); fs.rmSync(dir, { recursive: true, force: true }); process.exit(r.status ? 1 : 0);
