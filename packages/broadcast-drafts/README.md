# Broadcast drafts

The app owns the mail until a sender accepts one exact request. This package has no listener, transport, address book, rendering engine or delivery service. Removing it affects no public site or CLI.

## Entry points

Build `openHost(storage, ports)` in a scope. Supply an `Actor` from a verified credential on each call. Never decode the actor from user input. Use unique draft IDs across the sender's namespace, never recycle them, and keep reader and writer permissions separate.

| Principal | Domain Api | Operations |
| --- | --- | --- |
| Any verified caller | `ReadApi` | ListDrafts, GetDraft, GetVersion |
| Writer or person | `AgentApi` | Reads, CreateDraft, EditDraft, Prepare, Discard, Restore |
| Person on the channel's current list | `ApprovalApi` | Approve, TakeBackApproval |
| App | `AppApi` | Reads, SetDestination, RecordChecks, HandOver, RecordHandover |

**The app must decode the raw request with `decodeCommand` before anything else.** Pass the unfiltered command object, including its operation tag. Never project a subset of its fields first. Domain's ordinary RPC struct decoder can drop extra keys. `host.submit(actor, id, raw, commandId)` performs this check for in-process adapters. Do not expose a generic submit tool. Bind only the named read or write operations allowed on that surface. Never mount the approval API on MCP, CLI or code mode. Empty lists grant nobody approval. A person can withdraw only on the approval's channel.

Text has exactly `subject`, `preview`, `body` and `label`. Copy an old version's text into a fresh draft to start again. Only the app supplies the optional source reference. Version numbers start at one. A revision counts events, not edits. Check results identify both the text version and preparation attempt. Edits and discards after approval require `endsApproval: true` and notify the approver. Repeating a command ID on a draft requires the same caller and input. Use a fresh ID for a new intent, including a new attempt after a rejection.

## Review and handover

The approval card carries the finished mail, estimated count, destination and permitted range, delivery warning, version, checksum and revision. Show the selected instant **and its time zone** before the click. Submit those exact values, or `due: null` for now. Use epoch milliseconds. SHA-256 covers an ordered tuple of subject, preview, HTML, plain text, destination reference, name and limits. The click binds that checksum to the revision, time and person. A changed template requires new preparation: edit the text (even unchanged), prepare and approve again.

`Checks.prepare` produces finished mail or reasons. `Checks.current` checks for template drift using only the stored finished mail and the app's template state. It must not read the source. If it cannot establish freshness it must fail, never substitute a new rendering. `destination` returns the current target and count. The host samples these under the draft lock for claims and again before offers. Never run a sender in a transaction. A command only records facts. Due approvals claim immediately. Later claims compete with edits and withdrawal on the same row.

Drive `wake(host, id)` from a timer and `sweep(host)` every few minutes. Monitor the sweep externally, inspect every returned exit, and alarm on old Preparing, overdue Approved, unresolved HandingOver and undelivered notices. Include a wake for immediate approvals. Lost timers must not suppress the sweep. A changed mail or invalid count before claim consumes the approval. Once claimed, even a failed recheck cannot prove that an earlier request was not accepted. Keep it locked and reconcile. Silence produces a notice immediately. A negative lookup releases only if it **started strictly after** the inclusive 30-minute deadline. A definitive refusal must be final for that key.

The sender must serialize by key, compare the whole request on repeats, return the original outcome, enforce the deadline and audience at acceptance, and make acceptance and its lookup record atomic. A timeout maps to `silent`, never `refused`. Lookup must be authoritative after expiry. One key may be offered more than once. No local algorithm can make a non-idempotent sender safe.

## Storage and proof

`memoryStorage(now)` uses an injected clock and one shared lock. It forgets everything on restart. The Domain platform rejects unsupported schedules, projections and streams. A persistent adapter implements `Storage`:

1. Lock or create the draft row. Read its snapshot and the receipt for `(draft id, command id)` under the same lock. A new snapshot is `{ state: null, version: 0 }`. Do not list empty rows.
2. Run `decide` exactly once under the lock. `now` must sample database time on this connection after acquiring the lock, not transaction start time. A bare `SendResult` means no write. A `Commit` includes the fingerprint and result, even for a refusal.
3. Atomically save snapshot, ordered event deltas, receipt and pending outbox rows. Keep the exact claimed request in the snapshot. Commit before returning. Make reads strongly consistent across connections. Never drop history, receipts or approval keys on discard.
4. Return pending events in stream order. Acknowledge by draft ID and sequence only after delivery. Delivery runs after commit and again in the sweep. Deduplicate notices by draft ID and sequence and cards by ID and revision. A crash after delivery can replay them.

Run `runSuite(openPair)` from `@rat-stack/broadcast-drafts/conformance`. For **each** case, `openPair(ports, now)` opens two independently usable hosts over one fresh isolated database. Inject the supplied synthetic ports and controllable clock on both connections. Exercise your real raw ingress via the returned hosts' `submit` methods. The suite fails on the first violation. `runCase` targets a named case; `runHistory` accepts generated `History` inputs. These checks do not simulate process death inside a transaction, database failover or the sender's own guarantees.

## Remove the cartridge

Stop new writes, reconcile every locked key, drain notices and export the history. Disconnect both wake paths and the APIs, then remove the dependency. The app retains all stored data.
