# Delivery after a lost acknowledgement

A recipient can apply a submission before the sender sees a reply. The sender retries with the same key. The recipient returns an `already-applied` receipt and leaves its effect log unchanged. A dead letter means the sender exhausted its attempts without a confirmed result. The recipient may already have applied the submission.

## Bounded check

Run the [Effect replay suite](../test/delivery-replay-spec.test.ts) from the workspace root.

```sh
pnpm --filter @rat-stack/spec build
pnpm --filter @rat-stack/core test test/delivery-replay-spec.test.ts
```

[DeliveryReplay.tla](DeliveryReplay.tla) with [DeliveryReplay.cfg](DeliveryReplay.cfg) generated 70,671 states, reached 15,060 distinct states at depth 24 and finished with zero queued. [SpecChecker's runner](../../spec/src/runner.ts) requires an empty queue for `checked`. The weakened runs stop at the first named violation and can leave states queued.

The search starts with one durably accepted submission, key 1 and five attempts including the first send. The sender owns the phase and attempt history. The recipient commits the effect and key together. The model counts effects independently of ledger membership. The network holds one current packet, up to one extra copy per attempt and a set of replies indexed by attempt. Identical replies coalesce. A copy can arrive any time after the first delivery, including after the sender closes the submission. Either host can stop and recover repeatedly. Durable state survives and the network retains its messages.

| Invariant | What must hold | Weakened configuration suffix |
| --- | --- | --- |
| `AtMostOneEffect` | The recipient applies at most one effect for the logical submission across all keys. | `MissingDedupe`, `Duplicate`, `ForgetLedger`, `FreshKeyOnRetry` |
| `StableKeyAcrossRetries` | Every sent packet carries the original key. | `FreshKeyOnRetry` |
| `NoSilentDrop` | Pending work has attempts left. Waiting work has a packet or reply. A terminal submission has a confirmed effect or an explicit dead letter. | `SilentDrop` |
| `DeadLetterIsTerminal` | The phase and recorded effect count stay fixed after exhaustion, including when a delayed reply arrives. | `LostAckOverwritesDeadLetter` |

`TypeOK` also checks message bounds, attempt history, ledger cardinality and evidence for success. The dead-letter snapshot is a history variable for the checker. The sender cannot read the recipient's effect count.

## Action map

| Action | Boundary exercised |
| --- | --- |
| `Send` | [runJoinDelivery](../src/join-delivery-machine.ts) reads a pending contact. The intake adapter captures the actual submission ID and pauses at a Deferred barrier. |
| `Apply`, `Duplicate`, `ApplyCopy` | A test recipient checks the key, appends the effect once and returns a receipt. A network copy reuses the captured key without another sender attempt. |
| `DropPacket`, `LoseAck`, `Timeout` | The test clock reaches the machine's deadline before application, after application with a discarded reply, or after application with a delayed reply. Each timeout must leave a due retry in the contact store. |
| `RetryOrClose` | The replay harness starts another attempt or records a terminal receipt at the cap and removes pending work. |
| `Ack` | A current reply releases the second barrier and the machine clears the contact. The harness checks that an old reply cannot replace the dead letter. |
| `CrashSender`, `RecoverSender`, `CrashRecipient`, `RecoverRecipient` | The model stops and resumes each host independently. The restart witness takes the recipient offline between attempts and exercises ledger recovery. |

The suite replays each counterexample with the fault enabled, then requires the guarded run to diverge at the violating step. `MissingDedupe` and `ForgetLedger` disable network copies to isolate lost replies. `Duplicate` exposes the shorter single-send failure. The fresh-key run checks key identity first, then isolates `AtMostOneEffect` so the second application is visible. The lost-reply witnesses produce two effects with the fault and one effect plus a replay receipt with the guard.

## Limits

The bounded check covers safety under at-least-once delivery. It assumes one durable owner per side, a key unique to the submission and an atomic recipient commit. Dropping a packet before delivery removes it entirely. If all packets are lost, the sender can exhaust the budget with zero recipient effects. There is no automatic reopen.

The recipient ledger, attempt cap and dead-letter receipt live in the test harness. The production machine handles one attempt and retention. Deployed persistence, external provider effects outside the ledger, physical crash recovery, operator replay, fairness, eventual delivery and unbounded time remain **not-checked**.
