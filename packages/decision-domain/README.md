# Decision domain cartridge

`@rat-stack/decision-domain` owns a person's decision inbox. Desks propose decisions. Switchboard chooses what the person sees. Only the person answers. It is a pure `@alchemy.run/domain` model, so it runs in memory for tests and on Durable Objects in a host. [`@rat-stack/decision`](../decision/README.md) draws one card. This package owns the records behind all of them.

## Who may write what

[`authority.ts`](src/authority.ts) is the only table of permissions. Every command and read checks it, whichever Api it arrives through.

- **Desk**: proposes decisions and reports progress on its own cards. It reads only its own cards.
- **Switchboard**: opens, triages, annotates, wakes and closes cards, and posts bulletins. It can't send or undo a person's answer.
- **Person**: edits or withdraws through verified chat messages, leaves notes, answers, undoes, snoozes, moves a card between buckets and acknowledges bulletins. A person never sees a proposal.
- **Side chat**: reads one card, adds notes to it and wakes it. The caller names a decision and a thread, and both must match the card's `sideChatRef`. It can't answer, undo, open or close anything.

Only Switchboard can mark a decision reversible. A proposal cannot set the mark. A triage that changes the content digest or guard class clears it unless Switchboard supplies it again.

With `DECISION_SIDE_CHAT_TIE=true`, the host grants `sideChatTie` to the person. The default is off: new requests carrying the field are refused, but saved retries and stored ties survive. This permission does not enable any action by itself.

A person who opened a chat first can send `tieSideChat: { environmentId, threadId }` alongside `provenance` on SubmitDecision, EditDecision or NoteDecision with `close: true`. The side-chat message must name that thread. A different environment or thread gets `SideChatTaken`. Without the field, the existing thread check applies.

The first accepted action on an unbound card, including a waiting one, commits `SideChatTied` immediately before its own events. The tie alone changes neither timing nor revision. Refusals add nothing. Undo keeps the tie. SleepForInvestigation and triage can replace it.

Only a signed-in person can answer or undo. With chat answers enabled, a person can answer an unguarded `decision` with `reversible.value` true in its own thread. T3 sends the exact words in `note` and the thread, message and delegation flag in `provenance.saidInChat`. The message cannot answer this card again, even after undo. Chat answers allow at least 60 seconds to undo. Taps keep the configured window (10 seconds by default). Terminal words do not count.

`Unauthorized` says why: the wrong kind of caller, another desk's card, or work that tried to start inside the undo window.

## Waiting for the desk

The single-card bridge maps a withdrawal to `resolved`. Read `closing.withdrawn` on the domain record to distinguish it from a resolution.

The host grants the person two independent permissions. `DECISION_SIDE_CHAT_EDITS=true` grants `sideChatEdits` for `EditDecision` and `TakeBackEdit`. `DECISION_SIDE_CHAT_CLOSE=true` grants `sideChatClose` for withdrawals. Both default to off. Neither permission is needed for ordinary notes.

A verified message can do one thing per card: answer, edit, take back an edit or withdraw. `EditDecision` takes the `cardRevision`, `contentDigest` and `contentChangedAt` the person saw (omit the time only if absent on the card), the exact words in `note`, chat provenance and a strict `patch`. Only `title`, `statusSummary`, `facts`, `why`, `autoExpandContext` and `dropChoice` are allowed. Only unguarded cards with `need: "decision"` allow edits. Approvals and hands-on requests can still be withdrawn. Changing the title clears the reversible mark. Dropping a choice by value keeps the mark but must leave at least two real choices. Later and Skip are protected and do not count.

`TakeBackEdit` uses the same checks and takes the original chat message ID as `editMessageId` instead of a patch. It restores the latest outstanding edit, including choice order and recommendation, only if the edited fields still match. It appends a `personEdits` entry with `takesBack`, clears the reversible mark when bringing back a choice and leaves rows alone.

When preparing `TriageDecision` from an export, send `personEditsSeen` equal to the length of `personEdits` (zero if absent). A later person edit blocks the whole patch, including bucket moves, with `SubmissionConflict`. Omit the count to keep the previous behavior.

An edit stores the words, message and both versions in `DecisionTriaged.personEdit`. It raises the revision without ending a desk wait. The card and its eventual answer carry `personEdits`. Changing a row recommendation also advances the chat freshness time.

With `close: true`, `NoteDecision` requires a verified chat message and the exact `cardRevision` and `contentChangedAt` the person saw. Omit the time only if absent on the card. A correction can change the time without changing the revision. A mismatch returns `SubmissionConflict` with the current card. The full withdrawal note precedes the deletion frame. Even a guarded card can be withdrawn, never approved by closing. The exact words stay in `body` and `closing.quote`. Retry with the same key and input.

Without a close, `NoteDecision` ignores `contentChangedAt` and records the person's words and the revision they saw, even if the question has changed. A retry with the same key and words keeps the original tap. A different body conflicts. The note is never an answer or permission to act. An answered card keeps its answer. A closed card refuses new notes.

On an undecided card the latest note starts a fresh 24-hour wait. A longer personal Later still controls when the card returns, even if Switchboard replies first. Every unanswered note gets an `answeredAt` when Switchboard changes the content, closes the card or wakes it. If a side chat finishes during the wait, its wake succeeds and any summary stays on the card, but only Switchboard can bring the card back early. Moving a card between buckets or adding a plain annotation doesn't count. Expiry, answering, choosing Later or starting a side chat clears `withDesk` without marking a reply: none means the desk responded. A desk can't wake a personal Later.

## Entry points

- `@rat-stack/decision-domain/decision-domain.model` has the model and its handlers.
- `.../person-api.api`, `.../switchboard-api.api`, `.../desk-api.api` and `.../side-chat-api.api` are the four Apis.
- `.../inbox-store` is the index port, and `.../inbox-memory` is its in-memory version.
- `.../wake-delivery.external` is the port that wakes Switchboard.
- `.../decision-actor.middleware` is the sign-in the host must supply.
- `.../inbox-stream` has the frames for a live inbox, and `.../cold-export` has the backup format.
- `.../decision-card-bridge` turns a record into the shapes `@rat-stack/decision` reads.
- `.../digest` has the three hashes.
- `.../conformance` runs the vectors.

## Wire a host

1. Host `DecisionDomain.layer(DecisionDomainHandlers)` with your platform, an `InboxStore` and a `WakeDelivery` adapter.
2. Implement `RequireDecisionActor`. Work out the caller from a verified credential, never from a field in the request. Sign in as `Person` only from the person's own session. In T3 Code a card, an agent or a schedule can add a message with the user role, so a message never proves who sent it.
3. Serve `PersonApi` only where a person is signed in. Never expose it as MCP or CLI tools.
4. Drop a `wakeId` you have already delivered. Delivery can repeat.
5. Don't use a `submissionKey` as Domain's `commandId`. Domain returns the first receipt for a repeated `commandId` without looking at the content, so a conflicting answer would look accepted.

## Side chat tools

Serve `SideChatApi` over MCP with Domain's own projection:

```ts
import { toMcp } from "@alchemy.run/domain/Ai";
import {
  SideChatApi,
  sideChatTools,
} from "@rat-stack/decision-domain/side-chat-api.api";

export const SideChatMcp = toMcp(SideChatApi, { expose: sideChatTools });
```

It gives an agent three tools: `decision_GetDecision_ask`, `decision_AnnotateDecision_send` and `decision_WakeDecision_send`. Domain builds each name from the Api, the call and its kind.

## Rules worth knowing

- **Staleness.** An answer is checked against `contentDigest`, which covers the title, the choices and their consequences, the rows and the guard text. Facts, notes, progress and the suggested badge are left out, so editing them never makes an answer stale.
- **Revisions.** `cardRevision` rises when that content changes, a person edits the card in chat or an answer is undone.
- **Hashes.** Each is SHA-256 in lowercase hex. `specificsHash` hashes the guard text as written. The other two hash a JSON array of plain values, so another language can produce the same bytes.
- **Answers.** The chosen value goes under the key `choice`. Every row needs an answer too. A suggestion is only a badge, so leaving it unanswered gives `Incomplete`.
- **Undo.** The window defaults to ten seconds, and the card's `undoForMs` changes it. Work can't start until the window closes. A desk may show `queued` before then.
- **Retries.** Sending the same `submissionKey` with the same content changes nothing. `receiptFor(record, submissionKey)` finds its receipt, even after an undo.
- **Placement.** Once the person moves or snoozes a card, Switchboard can edit it but can't move it. The reply names the bucket it held back.
- **Side chat investigations.** `SleepForInvestigation` takes a card out of the queue while its side chat works. `WakeDecision` brings it back, and so does `AnnotateDecision` with `wake: true`. The card keeps its bucket and its answer digest. If the chat never reports, the card comes back after an hour, or at `wakeBy`. Neither call ends a snooze the person set for later.
- **Side chat ownership.** Only Switchboard or the person can set `sideChatRef`. A desk's proposal has no such field, so a desk can't name its own thread.
- **Wakes.** Switchboard is woken once per answer, when the undo window closes. Views, snoozes and bucket moves wake nobody.
- **Counts.** Only open cards count. An urgent bulletin never raises the urgent count.

## Privacy

Cards, notes and answers are private. Errors carry the latest record, but only to a caller who may see it. Domain's spans carry card IDs, so keep personal data out of them. `InboxColdExport` includes proposals and has no field for a credential. It copies `{{name}}` wrappers exactly.

## Remove the cartridge

1. Save an `InboxColdExport` if you want the history.
2. Disconnect the four Apis and the wake adapter in the host.
3. Remove the dependency, delete `packages/decision-domain` and its entry in `scripts/cartridge-seams.ts`, then run `pnpm install`.

The cards stay in the host's Durable Objects and index until their owner deletes them. The site and CLI don't mount this package.

## Check

Run `pnpm --filter @rat-stack/decision-domain check build test`. [DecisionDomain.spock](spec/DecisionDomain.spock) models one guarded card, and the tests require a counterexample for each of eighteen weakened models. The proof needs Z3, which CI installs.

[`vectors/decision-domain.v1.json`](vectors/decision-domain.v1.json) holds 149 synthetic cases for a host in any language. Decode them with `DecisionDomainVectors` and pass them to `runDecisionDomainVectors(vectors, open)`. The [reference test](test/conformance.test.ts) also plants six faulty hosts and counts the cases each one breaks.
