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

**The app must decode the raw request with `decodeCommand` before anything else.** Pass the unfiltered command object, including its operation tag. Never project a subset of its fields first. The package closes Domain command and query inputs and their RPC envelopes, including fields beside `input`. Do not let upstream adapters strip them. Use the APIs in process through `openHost`; the app owns authentication and any external transport. `host.submit(actor, id, raw, commandId)` performs this check for in-process adapters. Do not expose a generic submit tool. Bind only the named read or write operations allowed on that surface. Never mount the approval API on MCP, CLI or code mode. Empty lists grant nobody approval. After approval only someone listed on the approving channel can withdraw.

Text has exactly `subject`, `preview`, `body` and `label`. Copy an old version's text into a fresh draft to start again. Only the app supplies the optional source reference. Version numbers start at one. A revision counts events, not edits. Check results identify both the text version and preparation attempt. Edits and discards after approval require `endsApproval: true` and notify the channel. `Approve` and `TakeBackApproval` require a nonempty command ID. Repeating a command ID on a draft requires the same caller and input. Compare all IDs byte for byte, including case and trailing spaces. On MySQL 8 use `VARBINARY` or `utf8mb4_0900_bin`. Neither `utf8mb4_bin` nor the default `utf8mb4_0900_ai_ci` distinguishes every ID. Use a fresh ID for a new intent, including a new attempt after a rejection.

For example, pass the app's adapters and an injected clock to a scoped program:

```ts
import { memoryStorage, openHost } from "@rat-stack/broadcast-drafts";
import type { Ports } from "@rat-stack/broadcast-drafts";
import { Effect } from "effect";

const connect = Effect.fnUntraced(function* connect(
  now: Effect.Effect<number>,
  adapters: Ports
) {
  const store = yield* memoryStorage(now);

  return yield* openHost(store, {
    ...adapters,
    source: () => Effect.succeed(null),
    approvers: (channel) => adapters.approvers(channel),
  });
});
```

Keep the scope open while using the host. Supply `checks`, `destination`, `approval` and `sender` too. `source(id, actor)` can attach an immutable reference to each written version instead of returning null. It never supplies mail at handover. All ports must fail on an unreadable dependency. Never turn a read failure into an empty list or a sender refusal.

## Review and handover

The approval card carries the finished mail, estimated count, destination and permitted range, delivery warning, version, checksum and revision. Show the selected instant **and its time zone** before the click. Always supply `due` in epoch milliseconds and a named time zone. For “now” the click sender passes its timestamp and the app takes the earlier of that and its own time at first receipt. Keep that value unchanged on every retry. If someone chooses a future delivery time that has already passed at the click, the app must tell them and refuse before submitting. Every time has the same inclusive 30-minute window. A later click gets a stored refusal without changing the card. Read both `receipt.reply.phase` and `receipt.reply.due` after approval. Replaying an old `Approve` can still answer `Approved` after withdrawal, so read the current draft before showing the result. SHA-256 covers an ordered tuple of format version, draft ID, subject, preview, HTML, plain text, destination reference, name and limits. The click binds that checksum to the revision, time and person. A changed template requires new preparation: edit the text (even unchanged), prepare and approve again.

`Checks.prepare` produces finished mail or reasons. `Checks.current` checks for template drift using only the stored finished mail and the app's template state. It must not read the source. If it cannot establish freshness it must fail, never substitute a new rendering. `destination` returns the current target and count. The host samples these under the draft lock for claims and again before offers. `current`, `destination` and the membership read run with the row locked. They must not wait on the same connection or reacquire that row. A failed live check rolls the transaction back without spending the approval. Never run a sender in a transaction. A command only records facts. Due approvals claim immediately. Later claims compete with edits and withdrawal on the same row.

Drive `wake(host, id)` from a timer and `sweep(host)` every few minutes. If a sweep reports an acceptance it could not record, reconcile with the sender before approving again, even if a prior notice said the mail was released. Monitor the sweep externally, inspect every returned exit, and alarm on old Preparing, overdue Approved, unresolved HandingOver and undelivered notices. Include a wake for immediate approvals. Lost timers must not suppress the sweep. A changed mail or invalid count before claim consumes the approval. Once claimed, even a failed recheck cannot prove that an earlier request was not accepted. Keep it locked and reconcile. Silence produces a notice immediately. Only an `unknown` lookup **started at least five minutes after** the inclusive 30-minute deadline can release a lock without a definitive answer. During those five minutes, look up but never offer.

Removing an approver stops their waiting mail. Read membership under lock at approval, withdrawal and claim. An empty list authorizes nobody. If the list fails during a scheduled claim, keep the approval, raise one notice and retry until expiry. After expiry release without checks. Recheck membership before each offer. If the approver is gone, stop offering but keep reconciling the lock. An offer already in flight cannot be recalled. External state can change after the last check, so we offer the stored mail exactly as approved and only the sender can enforce freshness at acceptance.

Deliver notices to the channel's **current** recipients. `notify` returns `"delivered"` after success. On an empty or unreadable list it still receives the channel and an empty `recipients` array. Deliver to the app's required fallback address and return `"fallback"`. A missing fallback acknowledgement keeps the notice pending. A failed delivery cannot change a committed command's answer.

The sweep runs sends before preparations, then drains notices separately. Each pass runs at most eight drafts concurrently. The call budget is five seconds, a transaction gets 25 seconds, a wake gets 90 seconds and each draft's outbox gets 20 seconds. The submitting caller waits at most 15 seconds for post-commit delivery. A timeout stops waiting, not necessarily the underlying work. Set driver deadlines too. After an unclear approval reply, never tell the person “not approved”: if they still want the mail, repeat the exact click with the **same** command ID; otherwise take back the card and never repeat the click.

`TakeBackApproval` takes the card’s `revision` and `checksum`. Before approval a listed person on any channel can retire that card, leaving the mail ready with a fresh revision. After approval only its channel can take it back. If the list is down, retry or discard with `endsApproval: true` before handover. Read `reply.message`: a stale card stops nothing and a newer approval may be on its way. A matching locked or handed-over mail gets a refusal. Only the withdrawing person’s channel gets the notice; the replacement card shows everyone who took the previous card back and when.

## Sender contract

A queue that acknowledges an offer and decides later does not meet this contract. The key includes the draft ID, revision and checksum. Compare the whole request and refuse conflicting content without replacing the original decision. Under one key lock, replay any stored outcome. In the transaction that records acceptance, sample time after acquiring the lock, refuse before `due` and after `deadline`, and check the audience. Do not decide from a queue arrival timestamp.

Store **every** refusal, including early, expired, wrong count and gateway refusals, in the same place and with the same lock as acceptance before answering. Repeat offers get the same decision. If persistence fails, answer `silent`. A received but undecided request is also `silent`, never `unknown`. Dead or timed-out offers and lookups count as silence.

An acceptance must be visible to `lookup(key, deadline)` immediately. Clock difference plus the time from deadline check to lookup visibility must total **less than five minutes**. Prefer permanently closing expired unknown keys at the sender. No local algorithm can make a non-idempotent sender safe.

Run `runSenderSuite(open)` from `@rat-stack/broadcast-drafts/conformance` against an isolated sender with no external delivery. Return its `sender` and an independent `accepted` effect that reads one key per actual enqueue, including duplicates. Inject the supplied clock and count. Mark the key received before running `beforeLock`. Run it after receipt but before locking, so the suite can advance time across the deadline. It checks concurrent retries, undecided and post-deadline lookup, immediate visibility, conflicting content, early and late arrival, audience limits and durable decision replay. It cannot establish production clock skew or crash durability.

## Storage and proof

`memoryStorage(now)` uses an injected clock and a shared lock per draft. It forgets everything on restart. The Domain platform rejects unsupported schedules, projections and streams. A persistent adapter implements `Storage`:

1. Lock or create the draft row. Read its snapshot and the receipt for `(draft id, command id)` under the same lock. A new snapshot is `{ state: null, version: 0 }`. Do not list empty rows. Compare IDs case-sensitively. Store full Unicode bodies without a 64 KiB ceiling.
2. Run `decide` once per attempt under the lock. On deadlock roll back and retry the entire transaction, including `decide`. `now` must sample database time on this connection after acquiring the lock, not transaction start time. A bare `SendResult` means no write. A `Commit` includes the fingerprint and result, even for a refusal.
3. Atomically save snapshot, ordered event deltas, receipt and pending outbox rows. Keep the exact claimed request in the snapshot. Commit before returning. Make reads strongly consistent across connections. Never drop history, receipts or approval keys on discard.
4. `ids` must return every draft with work or open notices, without a row limit. It also backs `ListDrafts`, so include finished drafts too. Return pending events in stream order. Acknowledge by draft ID and sequence only after delivery. Delivery runs after commit and again in the sweep. Deduplicate notices by draft ID and sequence and cards by ID and revision. A crash after delivery can replay them.

Run the suite with a live scheduler so the slow-claim probe can finish. The injected host clock still controls draft times.

```ts
import { it } from "@effect/vitest";
import { runSuite } from "@rat-stack/broadcast-drafts/conformance";
import type { OpenPair } from "@rat-stack/broadcast-drafts/conformance";
import { TestClock } from "effect/testing";

export const checkHost = (openPair: OpenPair) =>
  it.effect("draft host", () => TestClock.withLive(runSuite(openPair)));
```

For **each** case, `openPair(ports, now)` opens two independently usable hosts over one fresh isolated database. Inject the supplied synthetic ports and controllable clock on both connections. Exercise your real raw ingress via the returned hosts' `submit` methods. The suite fails on the first violation. `runCase` targets a named case; `runHistory` accepts generated `History` inputs. The suite uses an injected clock. Test the app’s own fallback address and notice deduplication separately: the suite supplies its own `notify`. Also run `checkClock(store, trustedNow)` from the same export on each **real** connection with an independent trusted epoch-millisecond clock (default tolerance 1000 ms). These checks do not simulate process death inside a transaction, database failover or the sender's own guarantees.

## Remove the cartridge

Stop new writes, reconcile every locked key, drain notices and export the history. Disconnect both wake paths and the APIs, then remove the dependency. The app retains all stored data.
