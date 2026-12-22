import { expect, it } from "@effect/vitest";
import { Cause, Effect, Predicate, Tracer } from "effect";

import {
  DecisionConflict,
  DecisionDeliveryFailed,
  DecisionIntent,
  DecisionRecord,
  UndoTooLate,
} from "../src/index.js";
import { admitted, answered, decision, policy, submit } from "./fixture.js";
import { openScriptedHost } from "./scripted-host.js";

const privateNote = "synthetic-private-note";

const noted = DecisionIntent.cases.Answer.make({
  note: privateNote,
  values: { verdict: "decline" },
});

const recordTraces = () => {
  const spans: Tracer.NativeSpan[] = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  return { spans, tracer };
};

const outcomeOf = (span: Tracer.NativeSpan) =>
  Predicate.isTagged(span.status, "Ended") ? span.status.exit._tag : "Open";

const failureText = (span: Tracer.NativeSpan) =>
  Predicate.isTagged(span.status, "Ended") &&
  Predicate.isTagged(span.status.exit, "Failure")
    ? Cause.pretty(span.status.exit.cause)
    : "";

const named = (spans: readonly Tracer.NativeSpan[], name: string) =>
  spans.flatMap((span) =>
    span.name === name
      ? [
          {
            attributes: Object.fromEntries(span.attributes),
            outcome: outcomeOf(span),
          },
        ]
      : []
  );

it.effect(
  "records each port call by outcome and keeps answers and notes out",
  () =>
    Effect.gen(function* contentFree() {
      const { spans, tracer } = recordTraces();

      yield* Effect.gen(function* exercise() {
        const host = yield* openScriptedHost({ decision, policy });
        yield* host.send(submit(noted));
        yield* host.submits.settle(Effect.succeed(admitted(5000)));
        yield* host.send({ type: "UNDO" });
        yield* host.undos.settle(Effect.fail(new UndoTooLate({ revision: 0 })));

        const conflicted = yield* openScriptedHost({ decision, policy });
        yield* conflicted.send(submit(noted));
        yield* conflicted.submits.settle(
          Effect.fail(
            new DecisionConflict({
              record: DecisionRecord.cases.Answered.make({
                ...answered("approve"),
                intent: noted,
              }),
            })
          )
        );

        const unsure = yield* openScriptedHost({ decision, policy });
        yield* unsure.send(submit(noted));
        yield* unsure.submits.settle(
          Effect.fail(
            new DecisionDeliveryFailed({
              effect: "unknown",
              reason: "timeout",
              retryable: true,
            })
          )
        );
        yield* unsure.send({ type: "CHECK" });
        yield* unsure.reads.settle(Effect.succeedNone);
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));

      const submitted = {
        "decision.id": decision.id,
        "decision.intent": "Answer",
        "decision.revision": 0,
      };

      expect(named(spans, "DecisionTransport.submit")).toEqual([
        {
          attributes: { ...submitted, "decision.outcome": "Accepted" },
          outcome: "Success",
        },
        {
          attributes: { ...submitted, "decision.outcome": "DecisionConflict" },
          outcome: "Failure",
        },
        {
          attributes: {
            ...submitted,
            "decision.outcome": "DecisionDeliveryFailed",
          },
          outcome: "Failure",
        },
      ]);
      expect(named(spans, "DecisionTransport.undo")).toEqual([
        {
          attributes: {
            "decision.id": decision.id,
            "decision.outcome": "UndoTooLate",
            "decision.revision": 0,
          },
          outcome: "Failure",
        },
      ]);
      expect(named(spans, "DecisionStore.read")).toEqual([
        {
          attributes: {
            "decision.id": decision.id,
            "decision.outcome": "Missing",
          },
          outcome: "Success",
        },
      ]);

      for (const span of spans) {
        const text = [
          span.name,
          JSON.stringify(Object.fromEntries(span.attributes)),
          JSON.stringify(span.events),
          failureText(span),
        ].join("\n");

        expect(text).not.toContain(privateNote);
        expect(text).not.toContain("decline");
        expect(text).not.toContain(decision.title);
      }
    })
);
