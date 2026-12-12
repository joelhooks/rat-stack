---
name: test-behaviour
description: Pick the test shape that proves a behaviour. Use when you ask "how do I test this?", add a test, test a domain rule, a lifecycle, a retry, a session, a UI interaction, a timer, or a race, or review a test that might be tautological.
plain: "Name what the test proves, pick the shape for it, then plant a bug and watch the test fail."
diagram: |-
  what does it prove?
  ├ domain rule  → it.prop
  ├ history      → model test
  ├ UI behaviour → Scene
  └ one seam     → example
      │
  plant a bug → test fails
  restore     → test passes
---

# Test a behaviour

A test proves one behaviour. Name that behaviour before you write the test. Then pick the shape below that fits it.

Each shape returns a fixed, independent answer. A test that reruns the code under test cannot catch its mistakes. Read [tests that earn their place](/lore/tests-that-earn-their-place) first.

## 0. Proof or a permanent test?

Every fix needs proof. Proof can be a command that reproduces the bug, a temporary test, a runtime trace, or before and after output. Record it in the commit or pull request. The proof must fail on the old code at its assertion. A crash in setup, a missing fixture or a refused start proves nothing about the bug.

Proof is not a permanent test. Commit a new test only when both hold:

1. It catches a realistic regression that types, schemas, lint and the existing suite all miss.
2. People would hit it and we would drop work to fix it, or it guards a high-consequence area: secrets and permissions, data loss, a lifecycle that can stick or an intake job that can be lost, protocol correctness, a migration, or a measured budget.

Otherwise delete the temporary test before you commit. Zero new tests is a valid outcome for a narrow fix. When a test does clear the bar, add a row or an input to the existing property, table or model before writing a new `it`. Test at the lowest layer that fails on the old code.

In review, a request for a test names the regression it would catch and why the current checks miss it.

## 1. A domain rule: a property

A rule that holds for many inputs is an `it.prop` over Effect `Arbitrary` inputs. Use `it.effect.prop` when the check returns an Effect.

The core suite generates names and checks their length after trimming. The assertion states the accepted length without calling the validator:

```ts repo=rat-stack path=packages/core/test/join-identity.test.ts at=f1e24f7ee9f9b5f4a06574cb8c1646de001e4a3f lines=101-120

```

Read [property-based testing](/lore/property-based-testing).

## 2. Anything with history: a model

Sessions, retries, and lifecycles depend on earlier steps. Generate command sequences and check the real system against a small model after each step.

The inspection lifecycle replays generated histories against the real actor:

```ts repo=rat-stack path=packages/core/test/inspect-machine.model.test.ts at=1d4d3252326a216909ccec05e93312d1ab0eaf84 lines=214-219

```

Copy `skills/add-a-lifecycle-machine/templates/lifecycle.model.test.md` for a new machine. Read [model-based testing](/lore/model-based-testing).

## 3. UI behaviour: a Foldkit Scene

A Scene runs `update`, the view, and subscriptions together. Input and time are data:

- Input is a step: `pointerDown`, `click`, `type`, or `Subscription.emit`.
- Time is a Command. Resolve it with `Command.resolve(WaitX, CompletedWaitX(...))`.
- Do not use fake timers, a clock, or a DOM.

A race is a plain assertion. Resolve a stale timer after the state has moved on, then assert that nothing broke.

Assert on what the view shows: roles, text, and data attributes. Do not assert on Model fields.

The reader's copy button resolves the copy and then its reset wait:

```ts repo=rat-stack path=apps/web/test/reader-effect-ui.test.ts at=fea0a4f55b8fc76431cbc45040c4d13c244b86e5 lines=103-113

```

Read [UI behaviour is a scene](/lore/ui-behaviour-is-a-scene) for the Foldkit UI Toast race.

## 4. A seam: one example

An example test fits one interface between parts, such as a service over the real filesystem. Keep one, and supply services through a Layer:

```ts repo=rat-stack path=packages/core/test/file-inspector.test.ts at=1d4d3252326a216909ccec05e93312d1ab0eaf84 lines=24-34

```

## 5. A diagnostic someone relies on: a recording tracer

A span name, a failed span or a refusal reason that an agent or operator reads during an incident is part of the interface. Provide a `Tracer` that records every span it makes, run the behaviour, then assert on what it recorded:

- Span names use route templates and `Owner.operation`, never a raw id.
- A refused operation fails its span.
- A sequence of diagnostic reasons appears in the exact order you expect, for example missing, malformed, invalid, ok.
- No secret or personal value appears in any attribute value. Plant a canary value and search every attribute for it.

`apps/site/test/http-privacy.test.ts` and `apps/web/test/tracing.test.ts` show the recording tracer in rat-stack. Today they mostly assert what must be absent. Add the positive assertions when a diagnostic matters. Drop the diagnostic once to watch the test fail, then restore it. The [Effect Days 2026 workshop](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/Telemetry.test.ts#L26-L56) tests its spans the same way, with a [recording tracer in its test app](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/TestApp.ts#L280-L288).

## 6. Always: plant a bug

1. Break the behaviour the test protects.
2. Run the test. It must fail.
3. Restore the code. The test must pass.

Reject these tests:

- A tautological test computes its expected answer with the code under test.
- A change-detector test fails on any edit and proves no rule.
- A regression test for a bug the suite already covers adds nothing.
- A fix proof kept past its fix, when it fails the keep bar in section 0.

Do not rewrite an expected result to match broken code.
