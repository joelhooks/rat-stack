# Mailwatch

Mailwatch tests whether a watched sender sent a new inbound message, not whether a thread changed. Each watch names a Rat King desk. The host delivers to that desk through `Delivery` and supplies mailbox access through `MailboxSources`. The cartridge does not open Gmail connections or send mail.

## Run and retire

A host supplies `MailboxSources`, `Delivery`, the Effect CLI platform, and `sqliteMailwatch(stateFile)` to `runMailwatch(["tick"])` from `@rat-stack/mailwatch/cli`. Run that command once per host timer invocation. The SQLite adapter holds one writer lock for the invocation, persists the Alchemy Domain state, and commits events and command receipts atomically. Keep the state file and its SQLite sidecars in a private directory. Keep a separate backup of the state; deleting it forgets message IDs and pending fires.

`replay(watch, window?)` shows what would have fired over a bounded window, defaulting to 14 days. `arm(watch)` runs the same check before storing the definition. On first arm, the replay-marked history is the baseline; it does not page the owner. A successful arm or re-arm sets each selected account to its fresh replay token and unions the baseline IDs with the existing seen set. The arm baseline covers the full live overlap even when the mirror watermark lags the host clock. Baseline mail does not send inbound alerts; the unanswered-mail backstop still applies. `MailwatchApi` exposes `DisarmWatch`; raw tick and baseline commands are internal. Disarm refuses while committed work is pending, so removing the last active route cannot strand a delivery.

To disable, stop the timer, or replace its CLI seam with `@rat-stack/mailwatch/off`. To remove the package, copy `src/off.ts` to the host after dropping the cartridge dependency, remove the host registry entry, and remove the Mailwatch source from the capability Lean check. Retain the SQLite file and sidecars until pending fires and retention have been reviewed. There is no site Worker binding to remove.

## Mirror contract

- The adapter reads the Gmail API mirror in SQLite and resolves one source per account. It excludes deleted, spam and trash upstream. Non-`SENT` messages are inbound and `SENT` messages in the same `threadId` are reply evidence.
- Tokens are opaque, independently scoped per account, and never compared by this cartridge. For `Live`, the adapter re-reads a full overlap behind the committed token in one snapshot. For `Replay`, return a stable snapshot through every continuation and its matching live token. `syncedAt` is the account's upstream successful-pass time (`fresh_at`), not the time of the query. Do not advance the mirror token just because a read happened.
- The mirror syncs every 15 minutes. Stale means more than two hours behind by default. The live overlap defaults to twice the stale threshold and can be set separately. A late message outside the overlap is not guaranteed to fire; a late message inside it fires once per watch by message ID, including in a known thread.
- Backstop lookups use the message's account and thread. Only strictly later outbound mail at or before the deadline counts; default deadline is 24 hours. Do not declare an unanswered message until mirror freshness covers the deadline. A fresh tick clears a previously stale account once.
- Delivery is at least once. A receipt means the recipient accepted the fire. If delivery or receipt is uncertain, the host can see the same `fireId` again after restart. A consumer that needs exactly-once effects must dedupe by that ID.

`src/ports.ts`, `src/mailbox-sources.ts` and `src/delivery.ts` are the contract for adapter implementers. Test with the fake layers first; do not copy a production inbox into a fixture.
