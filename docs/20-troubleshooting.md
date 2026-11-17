# Troubleshooting and common errors

## MissingExchangeGuidException / ExchangeGuid does not match

The target MailUser must carry the source mailbox ExchangeGuid (and ArchiveGuid when the source has an archive). Stamp it on the target MailUser with Set-MailUser -ExchangeGuid (and -ArchiveGuid), wait for sync, and re-run T-14 pre-flight for that user. If an Exchange licence was assigned to the target before the GUID was stamped, the target became a mailbox: remove the licence, clean up, recreate the MailUser.

## LegacyExchangeDN missing as x500

Add the source LegacyExchangeDN as an x500 proxy address on the target MailUser: Set-MailUser <target> -EmailAddresses @{Add='x500:<LegacyExchangeDN>'}. Without it, replies to old mail and calendar items bounce.

## ExternalEmailAddress not a source address

The target MailUser's ExternalEmailAddress must be one of the source mailbox addresses (usually the primary SMTP), so mail keeps routing to the source until cutover. Fix with Set-MailUser -ExternalEmailAddress.

## No cross-tenant migration licence (EXCHANGEONLINE_T2TMBXMOVE)

Each user needs the Cross-Tenant User Data Migration licence. Assign it in the target (as the team rule expects) before T-14, then re-run pre-flight.

## Not in the migration eligibility group

The organisation relationship only allows members of the mail-enabled security group set as the migration scope. Add the user to the group in the source tenant; group membership can take a while to replicate.

## Mailbox on hold

Litigation hold, in-place holds and delay holds block a cross-tenant move. Get legal sign-off to release the hold, or keep the user out of the wave.

## TooManyBadItemsPermanentException (Failed in sync)

The move hit more bad items than allowed. At T-0 the user is listed for removal (approval) and remediation. Options: raise BadItemLimit on the migration user with business approval, or move the user in a later wave after cleaning the mailbox.

## NeedsApproval / skipped items

The move synced but skipped items need sign-off. T-4 "Exception: approve skipped items" lists the users; a lead or manager approves; the app runs Set-MigrationUser -ApproveSkippedItems. The skipped items are lost.

## OneDrive move Failed

Check the ODBFIX file (Reports). Common causes: the target OneDrive already exists (the user should have been on the Quest route), apostrophe in the UPN, the identity map is missing the user, trust not GoodToProceed. Fix, then reset the task and run T-0 OneDrive again.

## Teams webhook answers 400 or 404

The URL is from the old Office 365 connector (retired) or the workflow was deleted. Create a new one with Workflows > "Send webhook alerts to a channel" and paste it in Settings.

## Device code sign-in blocked

Conditional Access may block the device code flow. Use a jump box session and the "Browser on the hub" sign-in option, or ask the identity team for an exception for the admin accounts.

## Graph module 2.34 or later

The team endpoint scripts break on Microsoft.Graph 2.34+. Keep 2.32.0 on the hub (Install-Module Microsoft.Graph.Authentication -RequiredVersion 2.32.0).

## PIM role needs the portal

A role with an authentication context (MFA step-up) or an approver cannot be activated by script. Activate it in the PIM portal, then press the task's continue button.
