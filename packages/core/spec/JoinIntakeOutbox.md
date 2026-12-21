# Join intake outbox

A delivery or erasure can survive an index outage. The contact Durable Object commits the decision, the next sequence and a recovery alarm together. The index keeps the highest revision it has seen for each submission, including clears. Only active IDs appear under `pending:`. The five-minute sweep lists up to 100 of them and settles the underlying work.

## What was checked

Run `pnpm --filter @rat-stack/core test test/join-intake-outbox-spec.test.ts` and `pnpm --filter @rat-stack/interest test:runtime`. The `safe` model in [JoinIntakeOutbox.spock](JoinIntakeOutbox.spock) with `MAX_SEQ = 4` and `BUG = None` reached 111,158 distinct states at depth 21. The checker requires a complete result. Each weakened Spock model checks one named invariant and must return a nonempty trace.

| Invariant | What it checks | Weakened model |
| --- | --- | --- |
| TypeOK | Revisions, wake, facts and both message slots stay within their bounds. |  |
| NoResurrect | Membership matches the decision at the highest revision ever applied, tracked independently of the stored watermark. | Unordered, ForgetClear |
| OwedIsFindable | A delivery or erase request is indexed or has a dirty revision with a wake. | Split, SweepClear |
| CleanAgrees | An acknowledged revision and its membership agree with the index. | StaleAck |
| DirtyArmed | Even a pending clear has a recovery wake. | NoRearm |
| Retention | A physical payload has a wake at or before its deadline. | LateWake, DropExpiry |

## Action map

| Model | Runtime boundary |
| --- | --- |
| SaveDelivery, SaveSettled | `joinSave` writes sealed bytes and pending facts. `project` derives the decision from the rows inside the same transaction. |
| RequestErase, Remove, Complete | The first commit makes the guard and request durable. A separate transaction removes the payload. Tombstone settlement clears the request through `joinCompleteErasure`. A crash or delete failure can leave both request and payload present. |
| TimePasses, Expire | The deadline becomes due. Before capture or acknowledgement can proceed, the cell deletes expired bytes and revises the outbox while preserving explicit erasure. Reads also enforce expiry. |
| Capture | `joinOutboxAlarm` snapshots a dirty decision and replaces the native wake in a local transaction. |
| Apply | The RPC runs outside the contact transaction. `applyPendingRevision` atomically updates the watermark and active key. Equal decisions replay safely. Conflicts fail closed. |
| Ack | The second local transaction rereads the revision. Only a matching acknowledgement can mark it clean. Both visits choose the earlier of the retry and physical deadline. |
| Crash, ToggleIndex | Lose a call or its reply, or change index availability. A lost response after apply can cause a duplicate. |
| Select, SelectEmpty, Sweep | The sweep can observe an empty record before another commit. It has no direct write to the index. |

## Limits and recovery

The model follows one submission, two outstanding messages and one sweep reader. Each message holds one committed decision or a reply. Loss and availability changes can repeat. Time abstracts to early retry, deadline and late wake. Expiry and capture are separate transitions to expose the boundary. The implementation combines them in one transaction. The bounded run stops commits at revision four. The [induction suite](../test/protocol-proofs-spec.test.ts) proves all six invariants for every positive `MAX_SEQ`. It checks that the watermark tracks the highest applied revision, replies never lead the watermark and packets for the current revision agree with the work owed. The proof gives no guarantee about elapsed time, fairness across IDs, eventual provider availability or liveness.

Safety assumes local storage transactions include alarm changes, eventual retries use a fresh timestamp, and each submission has one authoritative cell. Recovery requires alarm delivery and a working index. A clean row retains its sequence in both objects. A later save or erase can safely supersede it. Readable legacy contacts initialize on access or operator backfill. Migration compares sealed bytes, deadline and sequence again inside the transaction. Backfill also checks for surviving erase requests on missing payloads. Unreadable legacy bytes retain the existing key-recovery policy. The application directory remains a separate discovery mechanism with the historical coverage limits described in [the intake model](README.md).

The Deferred replay follows the actual Unordered and StaleAck counterexamples up to their last step. It checks that production guards reject the unsafe result and that the latest revision settles. In workerd, a temporary SQLite constraint rejects only the outbox write. Moving projection outside the transaction left the payload and metadata committed. Removing the index ordering guard made revision one return `applied` after revision two. Both mutations were restored. The runtime suite also observes native alarm replacement, a failed payload deletion, recovery with and without expiry, duplicate and conflicting RPCs, and a scan past 105 clear watermarks.
