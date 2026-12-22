# Check harness

`@rat-stack/check-harness` gives every check the same verdict format and decides what a verdict means. It depends only on `effect`. [`@rat-stack/deploy`](../deploy/README.md) uses it for deploy checks and [`@rat-stack/judge-router/check`](../judge-router/README.md#evaluate-a-judge) for judge evals.

A `Verdict` has one of four outcomes: `passed`, `not-settled`, `failed` or `errored`.

- `runCheck(check, work)` runs a check and decodes its verdict. A crash, typed failure or malformed result becomes `errored`. Interruption still interrupts.
- `gateOutcome(verdict)` returns `pass`, `fail` or `unknown`. A pass needs exit code 0 and at least one control observation, so a check that looked at nothing cannot pass.
- `nextMove(verdict)` returns `repoll`, `stop` or `wake-owner`.
- `bindToRequest` and `appliesToRequest` tie a verdict to one deploy request. A verdict from another commit, attempt or time window does not count.
- `emit(verdict)` prints one JSON line. A pass returns normally. An unknown result exits 3. A failure keeps its own exit code, or 2 if it reported 0.
- `readOutput(check, output, observedAt)` reads that line back. Empty, multi-line or mismatched output becomes `errored`.
- `helpOnStderr` keeps CLI help off stdout, where the verdict goes.

## Check

Run `pnpm --filter @rat-stack/check-harness test`.

## Remove it

This is a library, so it has no entry in the cartridge catalog. Remove or replace `@rat-stack/deploy` and `@rat-stack/judge-router/check` first, then delete this package. It holds no state.
