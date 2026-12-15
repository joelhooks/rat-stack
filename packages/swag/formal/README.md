# Shelf inventory conservation

The [Shelf aggregate](../src/Shelf/Shelf.aggregate.ts) owns the production event log. This directory contains a separate, executable Lean model for a single SKU. No Worker imports it. The test runner starts a fresh in-memory Domain world for each history and compares the aggregate with the compiled model after every command.

## What the evidence covers

**`proved` in Lean.** [Inventory.lean](Shelf/Inventory.lean) tracks signed approved and shipped counters separately from the list of requests. The invariant requires both counters to be nonnegative, their sum to fit within stock, and each to equal a fresh count of the corresponding request phases. A cancelled request with a held unit still counts as approved.

[Proofs.lean](Shelf/Proofs.lean) establishes these claims for arbitrary natural slot counts and finite command histories.

- `Shelf.empty_inv` establishes the invariant for an empty shelf.
- `Shelf.step_preserves` preserves it across every command, including refusals.
- `Shelf.history_conserves` establishes it for the final state of any history from an empty shelf.
- `Shelf.cancel_keeps_reservation` shows that withdrawing an approved request moves it to cancelled-held and leaves both counters unchanged.
- `Shelf.ship_conserves_committed` shows that shipping an approved or cancelled-held request transfers one unit from approved to shipped while preserving their sum.
- `Shelf.trace_conserves` establishes the invariant for every intermediate state emitted by the same `trace` that [Oracle.lean](Oracle.lean) executes.

[Audit.lean](Audit.lean) prints each theorem's transitive axiom dependencies. The [runner](../scripts/check-lean.ts) accepts only subsets of `propext`, `Classical.choice` and `Quot.sound`. It rejects missing, repeated or malformed reports and checks that a temporary theorem using `sorry` fails specifically for `sorryAx`.

**`property-tested` agreement with TypeScript.** [The differential suite](../test/Shelf.lean.oracle.ts) checks seven directed histories and 100 generated histories. Four groups each run 25 generated suffixes of 1–32 commands from empty, pending, approved and cancelled-held starting histories. Every prefix also goes through the comparison. The inputs use four request slots, counts from zero to three, one allowed country, distinct email, source and address keys per slot, correct withdrawal secrets, a fixed clock and the operator and intake test principals.

The projection covers setting counts, ordinary submission, approval, decline, withdrawal, shipping and release. Submission repeats succeed even with no free units. New submissions need free stock and fewer than three pending requests per free unit. Both stock refusals report `OutOfStock`. The suite checks the result tag, stock count, both counters, every request status and every `unitHeld` bit. Cancelled-held and cancelled-released share the status `cancelled` and differ in that bit. The mutant control returns a unit on cancellation and must produce the first mismatch on step 4, with approved expected at 1 and observed at 0.

**`not-checked` by the proof.** The Lean compiler, JSON adapter, command mapping, TypeScript implementation, deployed storage and transaction isolation remain outside the proof. Generated histories sample agreement. They leave out concurrency, time advancement, expiry, alarms, qualification, identity collisions, invalid credentials, other SKUs, contact and publication effects, and rejection payloads beyond the tag. The aggregate's existing [model tests](../test/Shelf.model.test.ts) cover additional behavior.

## Run locally

Lean and Lake use the [pinned toolchain](lean-toolchain) `leanprover/lean4:v4.37.0`. The model uses Lean's bundled libraries and `omega` and has no external dependencies. With elan installed, the optional local installation command is `elan toolchain install leanprover/lean4:v4.37.0`.

From the repository root, run `mise exec pnpm@11.29.0 -- pnpm --filter @rat-stack/swag test:lean`. The uncached Turbo task also runs before the package test. It searches PATH and then `~/.local/lean-4.37.0/bin`. If both programs are absent locally, the runner warns `not-checked` and exits successfully. GitHub Actions requires both tools. Partial installations, wrong versions and failed checks always fail the task.

To inspect the executable directly, run the following from this directory with the pinned tools on PATH.

```sh
lake build
lake env lean Audit.lean
echo '{"version":1,"slots":1,"commands":[{"op":"setCount","n":1},{"op":"submit","id":0},{"op":"approve","id":0},{"op":"withdraw","id":0},{"op":"ship","id":0}]}' | .lake/build/bin/shelf-oracle
```

The oracle reads one history from stdin. Slot IDs start at zero. It writes a version 1 object with one entry in `steps` per command to stdout. Invalid input, including an out-of-range slot, produces a diagnostic on stderr and a nonzero exit.
