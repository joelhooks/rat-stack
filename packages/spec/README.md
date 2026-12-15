# @rat-stack/spec

Use this private package from Node tests. It runs Aiden Bai’s `tla-ts` 0.0.10 in a fresh child process for each model check or proof. The model, config and result travel over standard input and output. The runner writes no model files. It has no Worker entry point.

## Check a protocol

Provide `tlaTsLayer` to the test suite. Use `it.layer(tlaTsLayer, { excludeTestServices: true })` for real process deadlines. Call `SpecChecker.check` with the module name, TLA+ source, config text and an Effect duration budget. The [join intake suite](../core/test/join-intake-spec.test.ts) adds Node file services through its [fixture](../core/test/fixtures/protocol-spec.ts).

- `checked` means the checker explored at least one state and finished the bounded search with an empty queue. Assert a meaningful floor on distinct states for each safety model.
- `counterexample` carries the violation and trace. Each step has a zero-based index and a snapshot keyed by variable name. Values use TLA+ notation from `formatValue`, so a boolean is `TRUE` and a string includes its quotes. The action identifies the transition into the state. The label retains parameters and source locations when available. A temporal cycle can point back to index zero through `loopStart`.
- `notChecked` carries the reason a run could not finish. A budget expiry interrupts the scope and kills the child even during synchronous search. A safety check fails on this outcome. The join liveness test calls `warnNotChecked` to surface an inconclusive run in CI.

Use `onlyInvariant` with the indented invariant block in the join configs. It returns `None` if it cannot replace the block. Check each weakened model for the expected violation and replay the trace against its implementation.

## Replay a race

A `TraceDriver` maps action names to Effects and supplies an observation and a projection of each model step. `replayTrace` compares the initial observation, then dispatches one action at a time and compares again. It fails on an empty trace, an unmapped transition or the first divergent observation. It walks the recorded prefix and cycle once.

Use one `makeBarrier()` per pause. A worker runs `arrive` and waits. The driver runs `awaitArrival` before observing the pause, then `release` to let the worker continue. The [erase race](test/replay.test.ts) shows how the same schedule loses an erase without the guard and preserves it with the guard.

## Prove a law

Call `ProofChecker.prove` with the module name, source and budget. The built-in backend must discharge at least one obligation and leave no failed, unsupported, missing or omitted proofs to return `proved`. An `unproved` result counts unsupported obligations with failures and includes the prover’s reasons. A stopped or invalid run returns `notChecked`. The [retention example](test/tla-ts-checker.test.ts) proves the integer deadline law and weakens it to check the failure path.

## Run or remove

```sh
pnpm --filter @rat-stack/spec test
pnpm --filter @rat-stack/core test test/join-intake-spec.test.ts
```

The package test builds the runner first. Turbo builds it before dependent workspaces. After editing the runner, run `pnpm --filter @rat-stack/spec build` before invoking core tests directly.

To remove the cartridge, replace or remove the join protocol fixture and its test, remove the core dev dependency on `@rat-stack/spec`, delete this package and run `pnpm install`. Core’s separate `tla-ts` dev dependency supports manual CLI runs. No production composition or cloud resource changes.
