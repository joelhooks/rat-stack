import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Predicate, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  DecisionRefused,
  DecisionStore,
  DecisionTransport,
  DecisionView,
  UndoTooLate,
  submissionKey,
} from "../src/index.js";
import { DecisionActor } from "../src/machine.js";
import { submissionOf, undoRequestOf } from "../src/submission.js";
import { makeMemoryDecisionHost } from "../src/testing.js";
import {
  admitted,
  answer,
  answered,
  decision,
  observed,
  policy,
  submit,
} from "./fixture.js";
import { openScriptedHost } from "./scripted-host.js";

const isAccepted = DecisionView.guards.Accepted;

const press = submit(answer("approve"));

it.effect("a double press sends one submission and shows one receipt", () =>
  Effect.gen(function* doubleSubmit() {
    const host = yield* openScriptedHost({ decision, policy });

    yield* Effect.all([host.send(press), host.send(press)], {
      concurrency: "unbounded",
    });
    expect(host.sentKeys).toEqual([submissionKey(decision.id, 0, "a")]);

    yield* host.submits.settle(Effect.succeed(admitted()));
    expect(isAccepted(host.view())).toBe(true);
    expect(host.view()).toMatchObject({ settlement: "admitted" });
    expect(host.sentKeys).toHaveLength(1);
  })
);

it.effect("a reply that lands after the timeout never flips the card", () =>
  Effect.gen(function* lateReply() {
    const host = yield* openScriptedHost({ decision, policy });
    yield* host.send(press);
    yield* host.advance(policy.submitTimeoutMs - 1);
    expect(host.view()._tag).toBe("Submitting");

    yield* host.advance(1);
    const timedOut = host.view();

    expect(timedOut).toMatchObject({
      failure: { effect: "unknown", reason: "timeout" },
    });

    yield* host.submits.settle(Effect.succeed(admitted()));
    expect(host.view()).toEqual(timedOut);
  })
);

it.effect("the owner's answer beats the one still in flight", () =>
  Effect.gen(function* ownerFirst() {
    const host = yield* openScriptedHost({ decision, policy });
    yield* host.send(press);
    yield* host.send(observed(answered("decline")));

    const settled = host.view();

    expect(isAccepted(settled)).toBe(true);
    expect(settled).toMatchObject({
      answer: { values: { verdict: "decline" } },
      notice: "answered-elsewhere",
      settlement: "recorded",
    });

    yield* host.submits.settle(Effect.succeed(admitted(5000)));
    expect(host.view()).toEqual(settled);
  })
);

it.effect("undo stays open until the last millisecond of its window", () =>
  Effect.gen(function* undoWindow() {
    const host = yield* openScriptedHost({ decision, policy });
    yield* host.send(press);
    yield* host.submits.settle(Effect.succeed(admitted(5000)));
    yield* host.advance(4999);
    expect(host.view().actions).toEqual(["undo"]);

    yield* host.advance(1);
    expect(host.view().actions).toEqual([]);

    yield* host.advance(1);
    expect(host.view()).toMatchObject({ actions: [], settlement: "admitted" });
  })
);

it.effect("a repeated owner record does not restart the undo window", () =>
  Effect.gen(function* repeatedRecord() {
    const host = yield* openScriptedHost({ decision, policy });
    yield* host.send(press);
    yield* host.submits.settle(Effect.succeed(admitted(5000)));
    yield* host.advance(3000);
    yield* host.send(observed(answered("approve", 0, 5000)));
    yield* host.advance(1999);
    expect(host.view().actions).toEqual(["undo"]);

    yield* host.advance(1);
    expect(host.view().actions).toEqual([]);

    yield* host.send(observed(answered("approve", 0, 5000)));
    expect(host.view().actions).toEqual([]);
  })
);

it.effect("a newer recorded answer opens its own undo window", () =>
  Effect.gen(function* newerRecord() {
    const host = yield* openScriptedHost({ decision, policy });
    yield* host.send(press);
    yield* host.submits.settle(Effect.succeed(admitted(5000)));
    yield* host.advance(3000);
    yield* host.send(observed(answered("decline", 1, 5000)));
    yield* host.advance(4999);
    expect(host.view().actions).toEqual(["undo"]);

    yield* host.advance(1);
    expect(host.view().actions).toEqual([]);
  })
);

it.effect("two cards on one owner agree on the first answer", () =>
  Effect.gen(function* twoSurfaces() {
    const owner = yield* makeMemoryDecisionHost(decision, { undoForMs: 5000 });

    const openCard = Layer.build(
      DecisionActor.layer({ decision, policy }).pipe(Layer.provide(owner.layer))
    ).pipe(
      Effect.flatMap((services) => DecisionActor.pipe(Effect.provide(services)))
    );

    const first = yield* openCard;
    const second = yield* openCard;

    const settledView = ({ views }: typeof first) =>
      views.pipe(
        Stream.filter(isAccepted),
        Stream.runHead,
        Effect.map(Option.getOrThrow)
      );

    yield* first.send(press);
    yield* second.send(submit(answer("decline")));

    const [left, right] = yield* Effect.all(
      [settledView(first), settledView(second)],
      { concurrency: 2 }
    );

    expect(right.answer).toEqual(left.answer);
    expect(yield* owner.record).toMatchObject({ intent: left.answer });

    const reopened = yield* second.views.pipe(
      Stream.filter(DecisionView.guards.Idle),
      Stream.filter((view) => view.decision.revision === 1),
      Stream.runHead,
      Effect.forkScoped
    );

    yield* first.send({ type: "UNDO" });
    expect(Option.isSome(yield* Fiber.join(reopened))).toBe(true);
  })
);

it.effect("the memory owner replays keys and refuses what it should", () =>
  Effect.gen(function* memoryOwner() {
    const digested = { ...decision, contentDigest: "synthetic-digest" };

    const owner = yield* makeMemoryDecisionHost(digested, { undoForMs: 1000 });

    yield* Effect.gen(function* useOwner() {
      const transport = yield* DecisionTransport;
      const store = yield* DecisionStore;

      expect(
        yield* transport
          .submit(submissionOf(decision, answer("approve")))
          .pipe(Effect.flip)
      ).toEqual(new DecisionRefused({ reason: "content-changed" }));

      const submission = submissionOf(digested, answer("approve"));
      const receipt = yield* transport.submit(submission);
      expect(yield* transport.submit(submission)).toEqual(receipt);

      const conflict = yield* transport
        .submit(submissionOf(digested, answer("decline")))
        .pipe(Effect.flip);

      expect(Predicate.isTagged(conflict, "DecisionConflict")).toBe(true);

      const undo = undoRequestOf(digested);
      expect(yield* transport.undo(undo)).toEqual({ revision: 1 });
      expect(yield* transport.undo(undo)).toEqual({ revision: 1 });

      const next = { ...digested, revision: 1 };
      yield* transport.submit(submissionOf(next, answer("decline")));
      yield* TestClock.adjust(1000);

      expect(
        yield* transport.undo(undoRequestOf(next)).pipe(Effect.flip)
      ).toEqual(new UndoTooLate({ revision: 1 }));
      expect(yield* store.read("another-question")).toEqual(Option.none());
    }).pipe(Effect.provide(owner.layer));
  })
);
