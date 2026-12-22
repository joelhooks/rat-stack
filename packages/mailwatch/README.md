# Mailwatch

Mailwatch tests whether a watched sender sent a new inbound message, not whether a thread changed. Each watch names a Rat King desk. The host delivers to that desk through `Delivery` and supplies mailbox access through `MailboxSources`. The cartridge does not open Gmail connections or send mail.

## Run

A host supplies `MailboxSources`, `Delivery`, the Effect CLI platform, and `sqliteMailwatch(stateFile)` to `runMailwatch(["tick"])` from `@rat-stack/mailwatch/cli`. Run that command once per host timer invocation. `src/sqlite.ts` is the cartridge's own state store, not a Gmail mirror adapter. It holds one writer lock for the invocation, persists the Alchemy Domain state, and commits events and command receipts atomically. Keep the state file and its SQLite sidecars in a private directory. Keep a separate backup of the state; deleting it forgets message IDs and pending fires.

`replay(watch, window?)` shows what would have fired over a bounded window, defaulting to 14 days. `arm(watch)` runs the same check before storing the definition. On first arm, the replay-marked history is the baseline; it does not page the owner. A successful arm or re-arm sets each selected account to the live cursor at the end of its replay snapshot and unions the baseline IDs with the existing seen set. For overlap sources, the arm baseline covers the full live overlap even when the mirror watermark lags the host clock. Baseline mail does not send inbound alerts. On first arm, an enabled backstop still applies to matching mail inside the baseline window. `MailwatchApi` exposes `DisarmWatch`; raw tick and baseline commands are internal. Disarm refuses while committed work is pending, so removing the last active route cannot strand a delivery.

## Watch options

A message must be inbound, match a `senders` selector, and match no `excludeSenders` selector. Exclusions use the same address and domain selectors as inclusions, and always win.

| Subject terms | Body terms | Text needed after sender selection |
| ------------- | ---------- | ---------------------------------- |
| Omitted       | Omitted    | None                               |
| Set           | Omitted    | A subject match                    |
| Omitted       | Set        | A body match                       |
| Set           | Set        | A subject **or** a body match      |

Each match is a literal, case-insensitive substring, anywhere in that field. Empty terms are invalid. `bodyTerms`, when present, must contain at least one term. An explicit empty `subjectTerms` list matches no subject but can still take the body branch if configured.

- `replyWithinMs` enables the `Unanswered` backstop and sets when a message first becomes eligible to be checked, in milliseconds after the inbound message. Omit it to turn off the backstop in replay, arm preview and live ticks. Invites can fire inbound but never start a backstop when the source marks them.
- Re-arming applies exclusions to previously tracked backstop candidates. When exclusions are set, pre-upgrade candidates without sender evidence are dropped unless the current replay supplies that evidence.
- **Breaking default change:** existing stored definitions still decode without rewriting the database. Watches that already specify a deadline keep that deadline. Watches with no deadline stop creating `Unanswered` notices; to keep the old one-day deadline, re-arm with `replyWithinMs: 86400000`. Re-arming without a deadline clears tracked reply candidates. Already committed notices still follow the normal delivery and retry rules.

## Mirror contract

- The Gmail mirror adapter lives in the host's composition, outside this package. It reads the Gmail API mirror in SQLite and resolves one source per account. It excludes deleted, spam and trash upstream. Non-`SENT` messages are inbound. Extract `from` as a bare lowercase address from the header. Use the empty string when no sender is available: the message still counts as seen, but never matches a watch or starts a backstop.
- Watch senders match case-insensitively. `billing@example.test` matches just that address. `@example.test` matches the exact domain, not its subdomains. `@*.example.test` matches any depth of subdomain, not the apex. List both selectors to watch both.
- All timestamps (`Message.date`, `Reply.date`, `ReplayCursor.since`, `MailboxPage.syncedAt`, replay windows and the reply lookup's `since`) are epoch milliseconds. Durations are milliseconds. `syncedAt` is the account's upstream successful-pass time (`fresh_at`), not query time. The mirror syncs every 15 minutes; stale means more than two hours behind by default. Live ticks queue one stale notice when a watch's account first goes stale and one recovery notice when it becomes fresh again. The saved state keeps the episode across timer invocations and restarts. Replay and arm refuse stale sources; re-arming a retained account does not clear its episode.
- Cursors are opaque and scoped to one account. The cartridge checks token equality but does not parse or order tokens. For `Live`, return messages in source order. With an exact cursor, return every arrival strictly after the committed cursor, even if its message date is old. Set the watch's `overlapMs` to `0` for an exact source; omitted or zero overlap on the port requests no overlap. For a source without an exact cursor, re-read the requested overlap behind the committed cursor in one snapshot. The watch defaults to twice its stale threshold for those sources. A late message outside that source's overlap is not guaranteed to appear. Returned matching messages fire once per watch by message ID, including in a known thread.
- For `Replay`, return one stable snapshot through every continuation and its matching live cursor, including arrivals excluded by the date window. Pre-baseline means at or before that cursor, not older than a date. Replay and baseline can bound selection by message date; live ticks do not. Do not advance a cursor just because a read happened.
- `bodyContains(messageIds, terms)` is optional and scoped to the account already resolved by `MailboxSources`. It returns only matching IDs, once per page of eligible IDs. Never return body text or include it in error diagnostics. A body watch cannot arm or replay against an unsupported source. A failed body lookup leaves that page unstaged for retry.
- Backstop lookups use the same source and thread as the inbound message. A reply sent from another account can read as unanswered. Any strictly later outbound reply at or before the check time counts, even after the deadline. Replay and arm check through their replay horizon. Live ticks check through the tick time and wait until mirror freshness covers the deadline before declaring the message unanswered. `Message.invite: true` reports a calendar invite. `Message.replyKey` can carry Message-ID or References evidence for future cross-source matching; the cartridge does not use it today.
- Delivery is at least once. A receipt means the recipient accepted the fire. If delivery or receipt is uncertain, the host can see the same `fireId` again after restart. A consumer that needs exactly-once effects must dedupe by that ID.

`src/ports.ts`, `src/mailbox-sources.ts` and `src/delivery.ts` are the contract for adapter implementers. Test with the fake layers first; do not copy a production inbox into a fixture.

## Conformance vectors

[`vectors/replay.v1.json`](vectors/replay.v1.json) holds 33 synthetic mailboxes. Decode them with `MailwatchReplayVectors` and pass them to `runMailwatchReplayVectors(vectors, open)` from [`src/conformance.ts`](src/conformance.ts). `open` receives one mailbox and returns the host's `MailboxSource` over it. Load each message `body` into the mirror, where only `bodyContains` can read it. The runner replays the watch at the case's fixed time and compares the notices or the refusal. The [reference test](test/conformance.test.ts) uses the fake mailbox. These cases do not cover live cursors or delivery.

## Remove the cartridge

To disable, stop the timer, or replace its CLI seam with `@rat-stack/mailwatch/off`. To remove the package, copy `src/off.ts` to the host after dropping the cartridge dependency, remove the host registry entry, and remove the Mailwatch source from the capability Lean check. Retain the SQLite file and sidecars until pending fires and retention have been reviewed. There is no site Worker binding to remove.
