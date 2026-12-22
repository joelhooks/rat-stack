# @rat-stack/spec

This private Node package pins Spock 0.18.0. Provide `spockLayer` with `it.layer(spockLayer, { excludeTestServices: true })` for real process deadlines. The [core fixture](../core/test/fixtures/protocol-spec.ts) adds Node file services. Each run writes its source to a scoped temporary directory, starts the bundled binary and decodes its JSON report. Keep the checker out of Workers.

## Check a protocol

Give `SpecChecker.check` a module name, source text, model name and Effect duration budget. The [adapter](src/spock.ts) runs `spock check --exact --no-cache --ignore-expect`. Even when a model declares an expected failure, the test sees the underlying result.

- `checked` requires a successful search with at least one distinct state and no unchecked claims. Compare state counts and depth with the recorded bounds.
- `counterexample` carries the violation and trace. Each step has a zero-based index and JSON-encoded field values. A boolean reads as `true` or `false`. The action identifies the transition into the state. A temporal cycle can return to index zero through `loopStart`.
- `notChecked` carries the reason for an invalid, interrupted or incomplete run. The [process scope](src/checker-process.ts) kills the child on budget expiry. Both safety and settlement tests require a completed check.

## Check a single guard at a time

`checkGuardMutations(target, mutations, verify)` runs the suite against an unchanged temporary copy first. Each named mutation receives the original source and returns `Option.some(changedSource)`. A missing match or unchanged source stops the run with `MutationNotApplied`.

Point `verify(copy)` at the supplied file. A typed test failure kills the mutation. A successful check leaves it alive. Keep infrastructure errors out of the test failure channel. Defects and interruptions abort the run and release the temporary directory. The [guard tests](test/guard-mutator.test.ts) show how to find an untested rule by name.

## Replay a race

A `TraceDriver` maps action names to Effects and supplies an observation and a projection of each model step. `replayTrace` compares the initial observation, then dispatches one action at a time and compares again. It fails on an empty trace, an unmapped transition or the first divergent observation. It walks the recorded prefix and cycle once.

Use one `makeBarrier()` per pause. A worker runs `arrive` and waits. The driver runs `awaitArrival` before observing the pause, then `release` to let the worker continue. The [erase race](test/replay.test.ts) shows how the same schedule loses an erase without the guard and preserves it with the guard.

## Check observations against a model

Pass newline-delimited JSON to `TraceChecker.trace`. The first line describes the initial state. Later lines can include the action that led to the observed fields. `spock trace` reports a match, the first divergence or an inconclusive run. Inspect coverage for fields and actions the trace missed. The [local workerd test](../../packages/interest/test/delivery-replay.runtime.test.ts) checks receipt recovery after a restart and plants a duplicate effect.

## Prove a law

`ProofChecker.prove` runs `spock prove` with Z3. A proof must discharge every obligation, with at least one obligation and no unchecked claims. A failed obligation gives `unproved`. An unknown solver result or missing solver gives `notChecked`. CI requires Z3. The [delivery suite](../core/test/delivery-replay-spec.test.ts) checks induction for every positive attempt limit.

## Run the checks

From the workspace root, run the adapter tests and build the package before invoking dependent suites directly.

```sh
pnpm --filter @rat-stack/spec test
pnpm --filter @rat-stack/spec build
pnpm --filter @rat-stack/core test test/join-intake-spec.test.ts
pnpm --filter @rat-stack/interest test test/delivery-replay.runtime.test.ts
packages/spec/node_modules/.bin/spock fmt --check packages/core/spec/*.spock
packages/spec/node_modules/.bin/spock check packages/core/spec/JoinIntake.spock --model safe --exact
packages/spec/node_modules/.bin/spock prove packages/core/spec/DeliveryReplay.spock --model unbounded_proof
packages/spec/node_modules/.bin/spock x types packages/core/spec/DeliveryReplay.spock --model recipient
```

The [evidence ledger](../../SPEC.md) and site telemetry also use this package. `pnpm spec:telemetry` finds every `packages/*/spec/*.spock` model and the latest version of every `packages/*/vectors/<name>.v<N>.json` suite. Cite a new model in section 5 of the ledger, and run a new suite from its package's `test/conformance.test.ts`. The report fails until you do. Removing the checker would require replacing the protocol suites and runtime trace checks while preserving those readers.
