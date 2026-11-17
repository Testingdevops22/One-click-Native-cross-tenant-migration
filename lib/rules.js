'use strict';
/* Decision engine (v2: adds the team pre-flight licence, scope-group and ExternalEmailAddress checks). Each rule reads the wave (users + stage data) and returns findings:
   { rule, level: 'block'|'warn'|'route'|'tip', user?, stage, msg, why }
   block  -> the user is excluded from the next mailbox/OneDrive step until fixed
   warn   -> the engineer must acknowledge before the stage continues
   route  -> the user is sent down another path (Quest)
   tip    -> advice only
   Sources: Microsoft Learn, cross-tenant mailbox and OneDrive migration pages. */

const lc = s => String(s || '').trim().toLowerCase();
const guidEmpty = g => !g || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(String(g));

const RULES = [
  { id: 'map-missing', stage: 'import', level: 'block', title: 'Source or target address missing',
    why: 'Every stage keys on both addresses.',
    test: (w) => w.users.filter(u => !u.s || !u.t).map(u => ({ user: u.s || u.t || '(blank row)', msg: 'Row has no ' + (!u.s ? 'source UPN' : 'target UPN') })) },
  { id: 'map-duplicate', stage: 'import', level: 'block', title: 'Duplicate user in the map',
    why: 'A user listed twice would be moved or changed twice.',
    test: (w) => { const seen = new Map(), out = []; for (const u of w.users) for (const k of [lc(u.s), lc(u.t)]) { if (!k) continue; if (seen.has(k)) out.push({ user: u.s, msg: `${k} appears more than once` }); seen.set(k, 1); } return out; } },
  { id: 'batch-size', stage: 'import', level: 'warn', title: 'Wave larger than the batch size',
    why: 'Team standard is 250 per batch (overflow 300); Microsoft recommends 2,000 or fewer.',
    test: (w) => { const n = w.users.filter(u => !u.excluded).length, max = Number(w.settings.batchMax || 250); return n > max ? [{ msg: `${n} users in this wave; batch size is ${max}` }] : []; } },
  { id: 'apostrophe', stage: 'import', level: 'warn', title: 'Apostrophe in a UPN',
    why: 'Native OneDrive moves fail with "invalid character" on apostrophes.',
    test: (w) => w.users.filter(u => /'/.test(u.s + u.t)).map(u => ({ user: u.s, msg: 'UPN contains an apostrophe' })) },

  { id: 'src-missing', stage: 'preflight', level: 'block', title: 'Source mailbox not found',
    why: 'Nothing to migrate, or the address in the map is wrong.',
    test: (w) => w.users.filter(u => u.pf?.src && !u.pf.src.found).map(u => ({ user: u.s, msg: u.pf.src.error || 'Not found in source' })) },
  { id: 'src-type', stage: 'preflight', level: 'warn', title: 'Source is not a user mailbox',
    why: 'Shared and resource mailboxes need their delegates in the same wave.',
    test: (w) => w.users.filter(u => u.pf?.src?.found && u.pf.src.type && u.pf.src.type !== 'UserMailbox').map(u => ({ user: u.s, msg: `Type ${u.pf.src.type}` })) },
  { id: 'hold', stage: 'preflight', level: 'block', title: 'Mailbox on hold',
    why: 'Mailboxes and OneDrives on any hold are blocked from cross-tenant moves.',
    test: (w) => w.users.filter(u => u.pf?.src && (u.pf.src.lit || (u.pf.src.holds || []).length || u.pf.src.delayHold)).map(u => ({ user: u.s, msg: [u.pf.src.lit && 'Litigation hold', (u.pf.src.holds || []).length && `${u.pf.src.holds.length} in-place hold(s)`, u.pf.src.delayHold && 'Delay hold'].filter(Boolean).join(', ') })) },
  { id: 'auto-archive', stage: 'preflight', level: 'warn', title: 'Auto-expanding archive',
    why: 'Archive growth during the move causes failure.',
    test: (w) => w.users.filter(u => u.pf?.src?.autoExpand).map(u => ({ user: u.s, msg: 'Auto-expanding archive is on' })) },
  { id: 'tgt-missing', stage: 'preflight', level: 'block', title: 'Target MailUser not found',
    why: 'The move needs a pre-created MailUser in the target.',
    test: (w) => w.users.filter(u => u.pf?.tgt && !u.pf.tgt.found).map(u => ({ user: u.s, msg: u.pf.tgt.error || 'Not found in target' })) },
  { id: 'tgt-mailbox', stage: 'preflight', level: 'block', title: 'Target already has a mailbox',
    why: 'An Exchange licence assigned before ExchangeGuid was stamped creates a mailbox and the move fails.',
    test: (w) => w.users.filter(u => u.pf?.tgt?.found && u.pf.tgt.type && u.pf.tgt.type !== 'MailUser').map(u => ({ user: u.s, msg: `Target is ${u.pf.tgt.type}, expected MailUser` })) },
  { id: 'guid-mismatch', stage: 'preflight', level: 'block', title: 'ExchangeGuid does not match',
    why: 'Causes MissingExchangeGuidException.',
    test: (w) => w.users.filter(u => u.pf?.src?.found && u.pf?.tgt?.type === 'MailUser' && lc(u.pf.src.guid) !== lc(u.pf.tgt.guid)).map(u => ({ user: u.s, msg: `Source ${u.pf.src.guid} / target ${u.pf.tgt.guid || 'empty'}` })) },
  { id: 'archive-guid', stage: 'preflight', level: 'block', title: 'ArchiveGuid not stamped',
    why: 'Source has an archive; the target MailUser needs the same ArchiveGuid.',
    test: (w) => w.users.filter(u => u.pf?.src?.archive && u.pf?.tgt?.type === 'MailUser' && lc(u.pf.src.archiveGuid) !== lc(u.pf.tgt.archiveGuid)).map(u => ({ user: u.s, msg: 'Archive present in source, ArchiveGuid differs in target' })) },
  { id: 'ldn-x500', stage: 'preflight', level: 'block', title: 'LegacyExchangeDN missing as x500',
    why: 'The target MailUser needs the source LegacyExchangeDN as an x500 address.',
    test: (w) => w.users.filter(u => u.pf?.src?.ldn && u.pf?.tgt?.type === 'MailUser' && !(u.pf.tgt.addresses || []).some(a => lc(a) === lc('x500:' + u.pf.src.ldn))).map(u => ({ user: u.s, msg: 'x500 for source LegacyExchangeDN not found on target' })) },
  { id: 'ext-email', stage: 'preflight', level: 'block', title: 'ExternalEmailAddress not a source address',
    why: 'The target MailUser must point at one of the source mailbox addresses, or mail routing breaks after cutover.',
    test: (w) => w.users.filter(u => u.pf?.src?.found && u.pf?.tgt?.type === 'MailUser' && u.pf.tgt.external && !(u.pf.src.addresses || []).some(a => lc(a).replace(/^smtp:/, '') === lc(u.pf.tgt.external))).map(u => ({ user: u.s, msg: `Target ExternalEmailAddress ${u.pf.tgt.external} is not on the source mailbox` })) },
  { id: 'src-licence', stage: 'preflight', level: 'block', title: 'No Exchange licence on the source',
    why: 'Team pre-flight rule: source users need an active Exchange plan (shared mailboxes are exempt).',
    test: (w) => w.users.filter(u => u.pf?.src?.found && u.pf.src.exchangePlan === false && u.pf.src.type !== 'SharedMailbox').map(u => ({ user: u.s, msg: 'No EXCHANGE_S_* plan in Success state' })) },
  { id: 'tgt-licence', stage: 'preflight', level: 'block', title: 'No Exchange licence on the target',
    why: 'Team pre-flight rule: the target user needs an Exchange plan.',
    test: (w) => w.users.filter(u => u.pf?.tgt?.found && u.pf.tgt.exchangePlan === false).map(u => ({ user: u.s, msg: 'No EXCHANGE_S_* plan in Success state on the target' })) },
  { id: 't2t-licence', stage: 'preflight', level: 'block', title: 'No cross-tenant migration licence',
    why: 'Each user needs the Cross-Tenant User Data Migration licence (service plan EXCHANGEONLINE_T2TMBXMOVE).',
    test: (w) => w.users.filter(u => u.pf?.tgt?.found && u.pf.tgt.t2tPlan === false).map(u => ({ user: u.s, msg: 'EXCHANGEONLINE_T2TMBXMOVE not found on the target user' })) },
  { id: 'scope-group', stage: 'preflight', level: 'block', title: 'Not in the migration eligibility group',
    why: 'The organization relationship only allows members of the migration scope group.',
    test: (w) => { if (!w.data.groupMembers) return []; const set = new Set(w.data.groupMembers.map(lc)); return w.users.filter(u => u.pf?.src?.found && !set.has(lc(u.s)) && !set.has(lc(u.sSmtp)) && !set.has(lc(u.pf.src.primary))).map(u => ({ user: u.s, msg: 'Not a member of ' + (w.settings.source.eligibleGroup || 'the eligibility group') })); } },

  { id: 'delegate-elsewhere', stage: 'delegations', level: 'warn', title: 'Delegate not in this wave',
    why: 'Mailbox permissions only move when owner and delegate move together; the app re-applies only those it can map.',
    test: (w) => { const inWave = new Set(w.users.flatMap(u => [lc(u.s), lc(u.sSmtp)])); return (w.data.delegations || []).filter(d => !inWave.has(lc(d.delegate)) && !w.lookup(d.delegate)).map(d => ({ user: d.owner, msg: `${d.right}: ${d.delegate} is not in the map` })); } },

  { id: 'odb-provisioned', stage: 'odbcheck', level: 'route', title: 'Target OneDrive already exists',
    why: 'The native move fails on an existing target OneDrive; these users go to Quest.',
    test: (w) => w.users.filter(u => !u.excluded && u.odb?.tgtExists).map(u => ({ user: u.s, msg: 'Routed to Quest' })) },
  { id: 'odb-none', stage: 'odbcheck', level: 'tip', title: 'No source OneDrive',
    why: 'Nothing to move for this user.',
    test: (w) => w.users.filter(u => !u.excluded && u.odb && u.odb.srcExists === false).map(u => ({ user: u.s, msg: 'No OneDrive in the source' })) },

  { id: 'graph-version', stage: 'env', level: 'warn', title: 'Graph module 2.34 or later installed',
    why: 'The team endpoint scripts break on Graph 2.34+; keep 2.32–2.33.',
    test: (w) => (w.data.env?.graphVersions || []).filter(v => /^2\.(3[4-9]|[4-9]\d)\./.test(v)).map(v => ({ msg: `Microsoft.Graph ${v} found` })) },
];

function evaluate(wave, stage) {
  const out = [];
  for (const r of RULES) {
    if (stage && r.stage !== stage) continue;
    let hits = [];
    try { hits = r.test(wave) || []; } catch (e) { hits = []; }
    for (const h of hits) out.push({ rule: r.id, level: r.level, stage: r.stage, title: r.title, why: r.why, user: h.user || null, msg: h.msg });
  }
  return out;
}

module.exports = { RULES, evaluate };
