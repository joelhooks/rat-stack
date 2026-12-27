---
name: model-a-protocol
description: Check a protocol with a small Spock model before you build or change it. Use when steps can interleave or die halfway, such as a crash between two writes, a retry after an unknown outcome, an alarm or sweep that redrives work, or two writers on one record. Also use when asked "can this race?", "what if it dies here?", or "model this", or before a durability design review.
plain: "Model the protocol in Spock, break each guard in the model and in the code, and never count an unfinished check as a pass."
diagram: |-
  design note
    │
  one .spock file
    ├ safety ── state counts
    ├ liveness ─ fairness
    └ weaker ─ named violation
    │
  flip guard ─ named violation
  break code ── twin fails
    ▼
  review, then build
---

# Model a protocol

Some jobs take two saves. You save the record, then you add it to a to-do list so a later job, the sweep, can find it and finish the work. If the program crashes between the two saves, the work is still owed and the sweep never finds it.

<HumanOnly>
<figure class="home-sketch">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/diagrams/two-saves-one-crash-dark.webp" width="1536" height="1024" />
<img src="/diagrams/two-saves-one-crash-light.webp" width="1536" height="1024" alt="Hand-drawn ballpoint sketch of two saves with a crash between them: step one, save the record, is done; step two, put it on the to-do list, never happens. An envelope is marked work still owed while a rat with a broom, the sweep, looks at an empty to-do list and says nothing to do." loading="lazy" />
</picture>
<figcaption>The first save worked. The second never ran, so the sweep has nothing to find.</figcaption>
</figure>
</HumanOnly>

<AgentOnly>
The first save worked. The second never ran, so the sweep has nothing to find.
</AgentOnly>

A protocol is a set of steps that share state, such as a request, a background delivery, a sweep and an erase on one record. Example tests run one order of those steps. A model checker runs every order within small bounds, including a crash between any two steps. It finds interleaving bugs that reading and example tests miss.

<HumanOnly>
<figure class="home-sketch">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/diagrams/every-order-dark.webp" width="1536" height="1024" />
<img src="/diagrams/every-order-light.webp" width="1536" height="1024" alt="Hand-drawn ballpoint sketch comparing a test with a checker: the test follows one chain of steps to a check mark, while the checker follows every branch of a tree and finds the one hot-pink path where a crash ends in a cross." loading="lazy" />
</picture>
<figcaption>Within the limits you set, the checker tries each order and shows you the one that breaks.</figcaption>
</figure>
</HumanOnly>

<AgentOnly>
Within the limits you set, the checker tries each order and shows you the one that breaks.
</AgentOnly>

The checker found this gap in our own signup on its first run. [What it found](#what-it-found) tells the story.

The worked example is the join-intake model in `packages/core/spec/`. Its `README.md` shows each part of this skill on real code. Its test is `packages/core/test/join-intake-spec.test.ts`.

## When to model

Model a protocol when its steps can interleave or stop halfway:

- A crash can land between two writes.
- A retry re-sends after an unknown outcome.
- An alarm, a cron sweep, or `waitUntil` finishes work the request started.
- Two writers can change one record.

Model it before the design review, so reviewers argue over a trace instead of prose. A pure fold, a read path, or a single atomic write does not need a model. Use a [property](/lore/property-based-testing) or a [model test](/lore/model-based-testing) for those.

A fix to a protocol that has no model does not wait for one. Land the fix with its failing-then-passing test.

## How to model

1. **Use the pinned checker.** `@rat-stack/spec` pins Spock 0.18.0. Its `spockLayer` runs the binary in a scoped process. Write one `.spock` file per protocol. Model exclusive phases with sum types. For example, `Mark` in `JoinIntake.spock` can be `None`, `Delivery` or `Erase`.
2. **Separate the steps.** Give each await an action. A crash can land between two writes unless the store commits them in one transaction. Map each action to its function and await in the spec README.
3. **Name the assumptions.** Give every provider guarantee a test or show what breaks without it. State each invariant in words. For example, `OwedIsFindable` requires an index entry for every pending delivery or erase.
4. **Check the safe model.** Define `init`, `next` and `invariants` in `model safe`. Record bounds, distinct states, generated states and depth. Investigate a smaller search for unreachable steps. For liveness, list fairness assumptions and show a trace that loops without one of them.
5. **Weaken one assumption.** Inherit the baseline with `..safe;`. Override one constant and isolate the invariant. For example, `IndexAfterRecord` sets `INDEX_AFTER_RECORD = true` and declares `expect = invariant(State::OwedIsFindable);`. Record the harm and the recovery path. When you can count owed work, alarm on a gap between accepted work and the sum of delivered, pending and erased work.
6. **Flip each guard.** Change it once in memory. Append a model that inherits the relevant settings and selects just that invariant. Require its exact name and a nonempty counterexample. The adapter uses `--ignore-expect` so tests see the actual violation.
7. **Give each flip a twin.** Run the same schedule against the implementation with `replayTrace` and Effect barriers. Break the guard once, watch the test fail, restore it and record the failure. Finding a test title and guard in source only ties them together.

## Run the checks

From the repo root, use the binary installed in the spec workspace.

```sh
spock=packages/spec/node_modules/.bin/spock
"$spock" fmt --check packages/core/spec/*.spock
"$spock" check packages/core/spec/JoinIntake.spock --model safe --exact
"$spock" check packages/core/spec/JoinIntake.spock --model IndexAfterRecord --exact
"$spock" prove packages/core/spec/DeliveryReplay.spock --model unbounded_proof
"$spock" x types packages/core/spec/DeliveryReplay.spock --model recipient
```

Use `spock x types` to inspect the TypeScript shape of trace observations. To check a recorded run, pass the file to `spock trace packages/core/spec/DeliveryReplay.spock observations.jsonl --model recipient`. The [workerd test](https://github.com/joelhooks/rat-stack/blob/main/packages/interest/test/delivery-replay.runtime.test.ts) feeds the checker observations from live local Durable Objects. It also plants a second effect and requires a divergence.

## Read the result

The [adapter](https://github.com/joelhooks/rat-stack/blob/main/packages/spec/src/spock-report.ts) distinguishes a finished search from a violation and an incomplete run.

| Result | Meaning |
| --- | --- |
| `checked` | The bounded search completed with at least one state and no unchecked claims. |
| `counterexample` | A trace shows a violation or deadlock. Check the invariant name or temporal loop. |
| `notChecked` | The run was invalid, interrupted or inconclusive. Keep the claim open. |

The join tests require safety and settlement to finish. Removing fair sweeps must produce a loop with work still owed. A malformed model or expired budget must yield `notChecked`.

Use `spock prove` with Z3 for induction. `DeliveryReplay` proves five safety invariants for any positive attempt limit under an atomic recipient commit. CI requires the solver. Without Z3 a local test can pass after confirming the proof was skipped. Record that proof as `not-checked`.

## What it found

On its first run, the join-intake model found three ways to lose owed work or an erase marker. The [Durable Object](/glossary#d) store wrote a record and its sweep index in two calls. Its `setState` reads and writes in two calls. And an erase can land inside the request's commit. Each is a weaker model with its harm and backstop in the README.

Then it checked candidate fixes. Making the erase marker sticky passed the `EraseSticky` invariants for late delivery writes, and that fix shipped with a twin. It does not settle `EarlyErase`: an erase inside the request's commit can prevent the ready save while the uniform answer still leaves. The early-erase gap remains open in `packages/core/spec/README.md`.

The obvious fix for the index was to mark it before saving the record. The model refused it in four steps:

1. The request saves the contact as `held` and dies.
2. The eraser marks the sweep index, ahead of its save.
3. The sweep reads the record, finds no marker, and clears the index entry.
4. The eraser writes the erase marker. The work is owed, and the sweep cannot find it.

The record and the index live in two Durable Objects, and no transaction spans them, so no ordering of the two calls holds the invariant. The current implementation keeps an outbox beside the record: the record, an index-owed entry with a sequence number, and an alarm are written in one transaction, and the invariant becomes "owed implies indexed, or the outbox is armed". The [outbox model](https://github.com/joelhooks/rat-stack/blob/main/packages/core/spec/JoinIntakeOutbox.md) checks that invariant. `MarkBeforeSave` records why the reorder failed. The reorder would have passed review, and the trace stopped it before it shipped.

Read [durability](/skills/durability) for the patterns these models check, and [add a lifecycle machine](/skills/add-a-lifecycle-machine) for the machines that run them.
