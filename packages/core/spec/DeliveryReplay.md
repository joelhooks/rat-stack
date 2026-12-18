# Delivery after a lost acknowledgement

A recipient can apply a submission before the sender sees a reply. The sender retries with the same key. The recipient returns the original receipt as `Replayed` and leaves its effect log unchanged. A dead letter means the sender exhausted its attempts without a confirmed result. The recipient may already have applied the submission.

The ledger records the evidence available at closure in `remoteEffect`.

| Value | Evidence |
| --- | --- |
| `applied` | A stored receipt proves the effect committed. It takes precedence over the caller's report. |
| `not-applied` | The caller confirms non-application across all attempts, or the atomic recipient refuses an over-budget attempt with no prior receipt. |
| `unknown` | An unconfirmed transport attempt may have taken effect. This is the default for `recordDeadLetter` without a receipt or explicit evidence. |

## Bounded check

Run the [Effect replay suite](../test/delivery-replay-spec.test.ts) from the workspace root.

```sh
pnpm --filter @rat-stack/spec build
pnpm --filter @rat-stack/core test test/delivery-replay-spec.test.ts
```

The `safe` model in [DeliveryReplay.spock](DeliveryReplay.spock) generated 71,075 states and reached 15,196 distinct states at depth 24. The [Spock adapter](../../spec/src/spock.ts) requests an exact search and checks the actual outcome even for expected violations.

The search starts with one durably accepted submission, key 1 and five attempts including the first send. The sender owns the phase and attempt history. The recipient commits the effect and key together. The model counts effects independently of ledger membership. The network holds one current packet, up to one extra copy per attempt and a set of replies indexed by attempt. Identical replies coalesce. A copy can arrive any time after the first delivery, including after the sender closes the submission. Either host can stop and recover repeatedly. Durable state survives and the network retains its messages.

| Invariant | What must hold | Weakened model |
| --- | --- | --- |
| `at_most_one_effect` | The recipient applies at most one effect for the logical submission across all keys. | `MissingDedupe`, `Duplicate`, `ForgetLedger`, `FreshKeyDuplicates` |
| `stable_key_across_retries` | Every sent packet carries the original key. | `FreshKeyOnRetry` |
| `no_silent_drop` | Pending work has attempts left. Waiting work has a packet or reply. A terminal submission has a confirmed effect or an explicit dead letter. | `SilentDrop` |
| `unknown_remote_effect_preserved` | An unconfirmed external attempt stays unknown at exhaustion even if later packets were dropped. | `CoerceUnknown` |
| `dead_letter_is_terminal` | The phase and recorded effect count stay fixed after exhaustion, including when a delayed reply arrives. | `LostAckOverwritesDeadLetter` |

The `safe` model also checks `receipt_consistent`, `network_consistent` and `outcome_consistent`. The dead-letter snapshot is a history variable for the checker. The sender cannot read the recipient's effect count.

`unconfirmed` models a separate transport without a shared receipt or deduplication guarantee. Each attempt may increment `external_effects` or leave it unchanged. The ledger cannot use that count to decide the outcome. The first ambiguous attempt sets `uncertain` for the rest of the retries. The at-most-one check covers only the transactional recipient. An external provider can apply multiple effects.

## Action map

| Action | Boundary exercised |
| --- | --- |
| `send` | [runJoinDelivery](../src/join-delivery-machine.ts) reads a pending contact. The intake adapter captures the actual submission ID and pauses at a Deferred barrier. |
| `apply`, `duplicate`, `apply_copy` | [DeliveryLedger](../src/delivery-ledger.ts) checks the key and returns the first receipt. The replay counts effects independently. A network copy reuses the captured key without another sender attempt. |
| `drop_packet`, `lose_ack`, `timeout` | The test clock reaches the machine's deadline before application, after application with a discarded reply, or after application with a delayed reply. Each timeout must leave a due retry in the contact store. |
| `unconfirmed` | The sender times out without access to the remote receipt. The weakened run misreports exhaustion as `not-applied`. |
| `retry_or_close` | The replay harness starts another attempt or calls `recordDeadLetter` at the cap and removes pending work. |
| `ack` | A current reply releases the second barrier and the machine clears the contact. The harness checks that an old reply cannot replace the dead letter. |
| `crash_sender`, `recover_sender`, `crash_recipient`, `recover_recipient` | The model stops and resumes each host independently. The restart witness takes the recipient offline between attempts and exercises ledger recovery. |

The suite replays each counterexample with the fault enabled, then requires the guarded run to diverge at the violating step. `MissingDedupe` and `ForgetLedger` disable network copies to isolate lost replies. `Duplicate` exposes the shorter single-send failure. The fresh-key run checks key identity first, then isolates `at_most_one_effect` so the second application is visible. The lost-reply witnesses produce two effects with the fault and one effect plus a replay receipt with the guard.

## Induction with Z3

Run `packages/spec/node_modules/.bin/spock prove packages/core/spec/DeliveryReplay.spock --model unbounded_proof` with Z3 on the path. Spock 0.18.0 discharged 215 obligations for the five safety invariants above. The proof assumes a positive attempt limit and the safe recipient protocol. It leaves eventual delivery and external provider behavior open. CI requires the proof. A missing local solver yields `notChecked`.

## Local runtime traces

`spock trace` compares observed states from live local Durable Objects with the `recipient` model. It hides sender actions `send` and `drop_packet`. A planted second effect must diverge.

The [workerd test](../../../packages/interest/test/delivery-replay.runtime.test.ts) drops the first acknowledgement and aborts the Durable Object. A fresh instance reads the original receipt. Repeating the key returns that receipt, even past the attempt cap. A sender that never saw the reply can still record exhaustion. The dead letter keeps the receipt and records `applied`. A fresh key refused past the cap records `not-applied`. A second object applies a delivery and loses its reply. The sender has no access to that receipt and records `unknown`. The test restarts the object and reads back all three outcomes. A stale delivery or another close leaves the first dead letter intact.

The [storage adapter](../../../packages/interest/src/delivery-ledger-store.ts) runs the recipient Effect and stores the receipt in one transaction. Use the same Durable Object for every attempt with a given key. The test increments a separate counter in that object's storage. A forced receipt write failure rolls back both writes. Older rows with `alreadyApplied: true` require a receipt. A legacy false value only proves the absence of a local receipt, so it reads as `unknown`. The memory implementation serializes decisions for replay. It cannot roll back arbitrary effects.

## Limits

The bounded check covers safety under at-least-once delivery. It assumes one durable owner per side, a key unique to the submission and an atomic recipient commit. Dropping a packet before delivery removes it entirely. If all packets are lost, the sender can exhaust the budget with zero recipient effects. There is no automatic reopen.

The production machine still handles one attempt and retention. The local test uses a scratch recipient. Only writes in the same storage transaction share its atomicity. Deployed persistence, external provider effects outside the ledger, physical crash recovery, operator replay, fairness, eventual delivery and unbounded time remain **not-checked**.
