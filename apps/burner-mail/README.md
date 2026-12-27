# BurnerMailStack

This Worker receives mail for our own test accounts. It cannot send, forward or reply. It uses the [burner mail cartridge](../../packages/burner-mail/README.md) and its own Alchemy state store, `alchemy-state-store-burner-mail`. The main Stack and site have no bindings to it.

## Configure

Use an Alchemy profile. Run `pnpm --filter @rat-stack/burner-mail-server plan` and check the zone and hostname before applying anything.

- Set `BURNER_MAIL_DOMAIN` to a **dedicated zone**. Email Routing has one catch-all per zone. Taking over an existing catch-all would divert its mail here. Leaving the domain empty skips routing and uses `mail.invalid` for local tests.
- Set `BURNER_MAIL_HOSTNAME` to mount the private API on a custom hostname. Workers.dev and previews are disabled.
- Supply `BURNER_MAIL_CALLER_TOKENS` as comma-separated `callerId:token` pairs. Use unique random tokens of at least 32 characters. Caller IDs use letters, digits, underscores and hyphens. Each caller ID may appear once per list. Rotate by adding the replacement to `BURNER_MAIL_CALLER_TOKENS_NEXT` under the same ID, switching clients, then promoting the replacement and clearing the second slot together. Empty lists deny all private requests.
- Set both `CF_ACCESS_AUD` and `CF_ACCESS_TEAM_DOMAIN` to also require a Cloudflare Access JWT. The team hostname ends in `.cloudflareaccess.com`. The Worker checks the issuer, audience, signature and expiry. A JWT alone grants no access.

Only `GET /healthz` is anonymous. All six POST routes and fleet MCP require a bearer. A missing, expired or foreign mailbox returns the same `AddressNotFound`. A full caller index returns `MailboxLimitReached`. Email senders get only `Mailbox unavailable` on refusal. The entire subscription catches failures because Alchemy includes the recipient in unhandled error logs. A storage outage can therefore reject a message permanently. Request a fresh test email after recovery.

## Data lifetime

Domain keeps an event log, and this cartridge's job is to forget. This is an approved exception to the Domain rule. Each plain SQLite BurnerMailbox owns its metadata and up to 20 messages. Its object name is the SHA-256 digest of the normalized address. CallerIndex reserves up to 25 address IDs per caller and stores only IDs and expiry times. Listing checks ownership and lifetime in each mailbox. A partially created reservation can occupy a slot until its deadline.

Every operation checks the deadline independently of alarms. Deletion and the mailbox alarm clear storage and the alarm, wake waiters and remove the index entry. The index also prunes on read and schedules the earliest remaining expiry. A late message cannot recreate a mailbox. Cloudflare may run an alarm after its deadline. Reads stop at the deadline.

Gone for every caller immediately; someone with Cloudflare account access could still recover point-in-time history for up to 30 days. For our own test accounts only.

Tools return untrusted text, HTML, links and possible codes. Those copies stay in transcripts. Do not use production accounts or customer mail.

## Verify

Run `pnpm turbo run check test build --filter=@rat-stack/burner-mail-server... --summarize`. The local test uses workerd's inbound email trigger and checks the live SQLite tables and alarms after the minimum 60-second lifetime.

## Remove the cartridge

To remove the service, disconnect the catch-all, stop minting and let existing addresses expire or delete them through their owners. Check the standalone plan before destroying BurnerMailStack with owner approval. Alchemy retains the zone's Email Routing toggle. Review that setting separately. Retire credentials and the dedicated state store after teardown. Remove this app and its registry entry before removing the client package.
