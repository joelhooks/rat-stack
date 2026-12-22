# Loops cartridge

`@rat-stack/loops` is a private Alchemy Domain model for deciding what an event does to an open loop. It has no deployed mount, source adapter, classifier network client, or ledger connection. The tests use Alchemy's in-memory platform and synthetic data only.

## What the model keeps

- `Loop` owns one append-only stream per loop. `LoopHistory` serves the rebuildable summary and cursor-paged history. Each event contains an event ID or an import source and external ID. An import supplies a title and may supply a summary and parent project ID. A classifier may suggest a title up to 60 characters for an automatically opened loop. Otherwise the opener uses the first valid link’s host and path (no query or fragment), or normalizes and trims the event text to 60 characters. Empty labels fall back to `Untitled loop`. Only that label is kept; history evidence is still the source ID, not the message or context.
- `RecentLoops` is a rebuildable, person-and-scope-keyed view. It retains every active loop per partition, in recency order. A close removes the loop from the view, not its history. The runner excludes future or closed loops on initial classification, ranks by distinct title-word hits, then recency and ID, and sends at most 20 to the classifier. View size and matching work grow with active loop count, not past openings. This slice does not establish a production capacity limit.
- `EventDecision` keeps the first decision per `(mode, eventId)`. It records the disposition, selected loop ID, opening label when needed for recovery, or eligible IDs for an escalation. It does not retain the raw model response or source payload. An explicit refinement appends a later decision; it does not replace the original log entry.

## Classification and replay

Implement `LoopClassifier` from `@rat-stack/loops/classifier` or use `LoopClassifier.fake`. The accompanying schemas define the wire shapes. `at` is an integer Unix timestamp in milliseconds. The source must supply globally unique, stable event IDs and nonblank person and scope. `surface` is a nonblank string so a backfill adapter can name its own source. `chosen` is a supplied candidate ID or `new`. `fits` is confidence that the event belongs to an existing loop; `p` is confidence for a specific candidate and `pAction` is confidence in the proposed action. Scores are finite numbers from 0 to 1. `latencyMs` is finite and nonnegative. `title` is optional even for `open` with `chosen: new`, so scoring-only adapters need not generate text. Candidates can supply an optional `summary` of up to 280 characters.

`noise` never writes a loop transition. Updates use the lowest of `fits`, the chosen candidate's `p`, and `pAction`. An open uses `pAction` and must choose `new` with `fits` below the ambiguous floor. Below 0.50 we ignore; from 0.50 up to the action bar we record `Escalate`. The defaults are 0.75 for open or waiting, 0.70 for advance and 0.95 for close. **One** event at or above the close bar suffices. Two weaker events never add up to a close. Supply validated overrides when constructing `LoopRunner.layer`.

Use `EventSource` from `@rat-stack/loops/source` and call `replayPage(mode, cursor)` from `@rat-stack/loops/replay`. The source must read a stable snapshot, return strictly ascending `(at, eventId)` pages after the cursor, and return an empty page only at the end. IDs are compared by JavaScript string order. Save the returned cursor after a page succeeds; never advance it on error. Run one ordered writer per model, including imports and refinement. Within one event, the runner persists the decision first, applies it idempotently to the loop, then waits for the candidate view to reach the resulting receipt. A retry uses the recorded decision and completes any missing transition. Import before replay and wait for the view to reach the import receipts before taking the first page. For historical fidelity, replay into an empty graph except for deliberately seeded imports; the recent view is not an as-of historical index.

`shadow` uses distinct decision streams and never changes loops or simulates a changing graph. It scores against the supplied graph as-is. A later reasoning adapter can supply the same classifier port and call `process(mode, originalEvent, "refine")` for an escalation. Ordinary replay never reclassifies a recorded event. Refinement uses the original candidate IDs, so it can recognize the intended loop even after it closes or receives a newer transition. It can remain escalated. The typed `application` result is `applied`, `stale` (closed or newer target), or `not-requested` (including shadow and escalations). Retries of an already applied transition still return `applied`, even if the loop subsequently closed. The caller owns the source payload and must not change it under the same event ID.

## Private surfaces

The native `LoopsApi` projects `ImportLoop` and `LoopHistory` to Domain HTTP, MCP and CLI. Mount only in a private composition with `RequireLoopsOperator` bound to real operator authentication. Do not expose runner writes, candidate lookups or decision streams as public tools. Calculate import targets with `importedLoopId(source, externalId)`; retrying that key does not change the original title or project. A different source can legitimately reuse an external ID. In-process callers must provide the trusted operator context for imports and history.

`LoopRunner.process` records static decision and application outcomes. The process and replay spans strip inherited attributes and end with no success payload or private failure details. Domain traces include keys, so the runner turns off inner Domain, source and classifier spans. Private surface mounts must apply the same trace and error redaction before exposing the native API.

Check with `pnpm --filter @rat-stack/loops test`.

## Conformance vectors

[`vectors/decide.v1.json`](vectors/decide.v1.json) holds 30 synthetic decisions. Decode them with `LoopDecisionVectors` and pass them to `runLoopDecisionVectors(vectors, evaluate)` from [`src/conformance.ts`](src/conformance.ts). `evaluate` receives the event, all loops, the classifier score and the thresholds. It returns the ranked candidate IDs and the decision. The [reference test](test/conformance.test.ts) uses `selectCandidates` and `decide`.

## Remove the cartridge

Rat-stack itself does not depend on the cartridge. Remove its workspace directory and refresh the lockfile; there is no Stack binding or resource to destroy here. In a downstream composition, disconnect the private API and runner layers before removing the package and handle retained data under the downstream privacy policy.
