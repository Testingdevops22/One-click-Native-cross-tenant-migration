# Pre-flight and decision rules

Levels: **block** excludes the user (written to InvalidUsers.csv with the reason); **warn** needs an acknowledgement before the phase continues; **route** sends the user down another path (Quest); **tip** is advice.

## Source or target address missing

Rule id: map-missing · level: block · stage: import

Every stage keys on both addresses.

## Duplicate user in the map

Rule id: map-duplicate · level: block · stage: import

A user listed twice would be moved or changed twice.

## Wave larger than the batch size

Rule id: batch-size · level: warn · stage: import

Team standard is 250 per batch (overflow 300); Microsoft recommends 2,000 or fewer.

## Apostrophe in a UPN

Rule id: apostrophe · level: warn · stage: import

Native OneDrive moves fail with "invalid character" on apostrophes.

## Source mailbox not found

Rule id: src-missing · level: block · stage: preflight

Nothing to migrate, or the address in the map is wrong.

## Source is not a user mailbox

Rule id: src-type · level: warn · stage: preflight

Shared and resource mailboxes need their delegates in the same wave.

## Mailbox on hold

Rule id: hold · level: block · stage: preflight

Mailboxes and OneDrives on any hold are blocked from cross-tenant moves.

## Auto-expanding archive

Rule id: auto-archive · level: warn · stage: preflight

Archive growth during the move causes failure.

## Target MailUser not found

Rule id: tgt-missing · level: block · stage: preflight

The move needs a pre-created MailUser in the target.

## Target already has a mailbox

Rule id: tgt-mailbox · level: block · stage: preflight

An Exchange licence assigned before ExchangeGuid was stamped creates a mailbox and the move fails.

## ExchangeGuid does not match

Rule id: guid-mismatch · level: block · stage: preflight

Causes MissingExchangeGuidException.

## ArchiveGuid not stamped

Rule id: archive-guid · level: block · stage: preflight

Source has an archive; the target MailUser needs the same ArchiveGuid.

## LegacyExchangeDN missing as x500

Rule id: ldn-x500 · level: block · stage: preflight

The target MailUser needs the source LegacyExchangeDN as an x500 address.

## ExternalEmailAddress not a source address

Rule id: ext-email · level: block · stage: preflight

The target MailUser must point at one of the source mailbox addresses, or mail routing breaks after cutover.

## No Exchange licence on the source

Rule id: src-licence · level: block · stage: preflight

Team pre-flight rule: source users need an active Exchange plan (shared mailboxes are exempt).

## No Exchange licence on the target

Rule id: tgt-licence · level: block · stage: preflight

Team pre-flight rule: the target user needs an Exchange plan.

## No cross-tenant migration licence

Rule id: t2t-licence · level: block · stage: preflight

Each user needs the Cross-Tenant User Data Migration licence (service plan EXCHANGEONLINE_T2TMBXMOVE).

## Not in the migration eligibility group

Rule id: scope-group · level: block · stage: preflight

The organization relationship only allows members of the migration scope group.

## Delegate not in this wave

Rule id: delegate-elsewhere · level: warn · stage: delegations

Mailbox permissions only move when owner and delegate move together; the app re-applies only those it can map.

## Target OneDrive already exists

Rule id: odb-provisioned · level: route · stage: odbcheck

The native move fails on an existing target OneDrive; these users go to Quest.

## No source OneDrive

Rule id: odb-none · level: tip · stage: odbcheck

Nothing to move for this user.

## Graph module 2.34 or later installed

Rule id: graph-version · level: warn · stage: env

The team endpoint scripts break on Graph 2.34+; keep 2.32–2.33.

