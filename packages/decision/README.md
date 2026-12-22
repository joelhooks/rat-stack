# Decision cartridge

`@rat-stack/decision` runs one decision card, from a person's choice to a receipt. It handles undo, retries and answers that arrive from somewhere else. The host owns the question and the recorded answer. The cartridge owns only the card in front of the person.

## Entry points

- `@rat-stack/decision` has the schemas, the two ports, the failures and `viewOf`.
- `@rat-stack/decision/machine` has `decisionMachine` and the scoped `DecisionActor` service.
- `@rat-stack/decision/contracts` defines `decision_read`, `decision_submit` and `decision_undo`. It contains no handlers.
- `@rat-stack/decision/capabilities` binds those contracts to the ports.
- `@rat-stack/decision/ui` has the Effect UI card.
- `@rat-stack/decision/conformance` runs the portable cases in `vectors/decision.v1.json`.
- `@rat-stack/decision/testing` has an in-memory owner.
- `@rat-stack/decision/off` is the disabled adapter and the plain-text prompt.

## Wire an application

The host supplies two ports. `DecisionTransport` sends answers and undo requests. `DecisionStore` reads the owner's record. It never writes one.

```ts
import type { Decision } from "@rat-stack/decision";
import { DecisionActor } from "@rat-stack/decision/machine";
import { DecisionCard, SendDecisionEvent } from "@rat-stack/decision/ui";
import { Layer } from "effect";
import { Component } from "effect/ui";

import { hostPorts } from "./host-ports.js";

export const cardFor = (decision: typeof Decision.Type) =>
  DecisionCard.pipe(
    Component.provide(
      SendDecisionEvent.layer.pipe(
        Layer.provideMerge(
          DecisionActor.layer({
            decision,
            policy: { replaySafe: false, submitTimeoutMs: 120_000 },
          })
        ),
        Layer.provide(hostPorts)
      )
    )
  );
```

Follow these rules in the ports:

- **Give every question a fresh `id`.** A recurring card asks a new question each time. The submission key comes from the ID, the revision and the operation, so a reused ID makes a new answer look like a repeat.
- **Let the first answer win.** Return the stored receipt when the same key repeats the same answer. Return `DecisionConflict` with the current record when the answer differs.
- **Raise the revision on undo.** The next answer then gets a new key.
- **Emit the current record when `changes` starts,** then every later one. Otherwise an answer recorded before the card subscribed stays invisible.
- **Push live status through `changes`.** After the answer, emit the `Answered` record again with `progress`: a `stage` of `queued`, `in_progress`, `completed` or `failed`, optional steps and a `sequence` that rises each time. A lower `sequence` never moves the card back. Pass the latest record when an old card opens, and it shows how the work ended.
- **Say `recorded` only when the owner holds the answer.** Use `admitted` when a transport merely took it.
- **Report `effect: "unknown"` when you can't tell** whether a send landed.
- **Set `replaySafe` only if the host drops a repeated key.** Otherwise the card won't resend an answer that may have landed. The person can check again or draft a message instead.
- **Return `undoForMs: 0` unless the host can really take the answer back.** A sent chat message usually can't be recalled.

A retryable undo failure restarts the card's local undo window. The owner still decides, and answers `UndoTooLate` when its own window has closed.

A browser that accepts a send only during the click needs an adapter that starts the send in a native click listener. `DecisionTransport.submit` then waits for that send to settle.

## Follow the work after the answer

The badge at the top of the card moves from "Needs approval" to "Sending…", then "Queued", "In progress" and "Done". A question card (`kind: "question"`) starts at "Needs an answer". The buttons leave as soon as the person acts, and the card becomes a one-line receipt. If the host sends steps, the receipt can expand to list them. Undo closes once work has started.

The cartridge ships no CSS. `decision-card` and `decision-body` stay mounted for the life of the card, so a host stylesheet can animate the height change. `decision-badge-attention`, `-active`, `-settled` and `-problem` are there for colour. The words carry the status on their own.

## Keep agents out of approvals

`decision_read` is available on every surface. `decision_submit` and `decision_undo` allow only the `session`, `http` and `rpc` surfaces, so an agent using MCP, the CLI or Code Mode can't approve its own request. Mount `decisionPersonCapabilities` only where a person is signed in.

The surface list can't tell a person from an agent holding an HTTP credential. The host's `Authorize` policy must refuse agent credentials on `http` and `rpc`. No input field names the person who answers.

## Privacy

Answers and notes never appear in span names, attributes or failure messages. Spans carry the decision ID, so don't put personal data in it. The cartridge stores nothing.

## Remove the cartridge

To turn answering off while the package stays installed, provide `disabledDecisionLayer` from `@rat-stack/decision/off` as the ports. Every submission fails as not sent, reads find nothing and no changes arrive. Show `plainTextPrompt(decision)` so the person can still reply by typing.

To remove the package, replace the seam with this local prompt:

```ts
interface PlainOption {
  readonly value: string;
  readonly label: string;
}

export interface PlainDecision {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly why?: string;
  readonly axes: readonly {
    readonly key: string;
    readonly label: string;
    readonly options: readonly PlainOption[];
  }[];
}

export const promptFor = ({ axes, title, why }: PlainDecision) =>
  [
    title,
    ...(why === undefined ? [] : [why]),
    ...axes.map(
      ({ label, options }) =>
        `${label}: ${options.map((option) => option.label).join(" / ")}`
    ),
    "Reply with your choice.",
  ].join("\n");
```

1. Remove `@rat-stack/decision` from the host's `package.json`.
2. Delete `packages/decision` and its entry in `scripts/cartridge-seams.ts`.
3. Run `pnpm install` and `pnpm turbo run check test build --summarize`.

### State disposition

- **Disabled**: The package stays installed. Open decisions and recorded answers stay with the host.
- **Removed**: No decision contract, actor or send remains. The host keeps its records.
- **Destroyed**: The cartridge holds nothing to destroy. The host's owner deletes its records and verifies they are gone.

## Check

Run `pnpm --filter @rat-stack/decision check test build`. [Decision.spock](spec/Decision.spock) models one card, a second surface and the owner. Messages can be lost, repeated or late. The tests require a counterexample for each of eight weakened models.

## Conformance vectors

[`vectors/decision.v1.json`](vectors/decision.v1.json) holds synthetic cases that any language can run. Each case gives a decision, a policy, some steps and the expected card. Decode them with `DecisionVectors` and pass them to `runDecisionVectors(vectors, open)`.

For each case, `open` returns a `step` function and an `observe` effect. A reply step answers the newest call on that port and does nothing if no call was made. The [reference test](test/conformance.test.ts) runs the machine and names the cases a faulty adapter breaks.
