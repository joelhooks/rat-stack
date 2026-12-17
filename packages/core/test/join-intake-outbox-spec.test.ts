import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SpecChecker, spockLayer, makeBarrier } from "@rat-stack/spec";
import type { Counterexample } from "@rat-stack/spec";
import { Effect, FileSystem, Path, Fiber, Layer, Schema } from "effect";

import {
  applyPendingRevision,
  commitPending,
  joinOutboxAlarm,
  OUTBOX_KEY,
  JoinOutbox,
} from "../src/join-intake-outbox.js";
import { memoryStorage } from "./fixtures/join-memory.js";

const module = "JoinIntakeOutbox";

const budget = "20 seconds";

const check = Effect.fnUntraced(function* check(model: string) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const spec = yield* files.readFileString(
    path.resolve(import.meta.dirname, "../spec", `${module}.spock`)
  );

  return yield* SpecChecker.use((checker) =>
    checker.check({ budget, model, module, spec })
  );
});

const replay = Effect.fnUntraced(function* replay(
  trace: Counterexample["trace"],
  staleAck: boolean
) {
  const local = memoryStorage();
  const index = memoryStorage();
  const id = "trace";

  const capture = Effect.fnUntraced(function* capture() {
    const captured = yield* makeBarrier();
    const delivered = yield* makeBarrier();

    const alarm = joinOutboxAlarm(
      local,
      () => Effect.undefined,
      Effect.fnUntraced(function* apply(key, seq, wanted) {
        yield* captured.arrive;
        yield* index.transaction((tx) =>
          applyPendingRevision(tx, key, seq, wanted)
        );
        yield* delivered.arrive;
      })
    );

    const fiber = yield* Effect.forkChild(alarm());
    yield* captured.awaitArrival;

    return {
      apply: captured.release.pipe(Effect.andThen(delivered.awaitArrival)),
      ack: delivered.release.pipe(Effect.andThen(Fiber.join(fiber))),
    };
  });

  const attempts = new Map<
    string,
    Effect.Success<ReturnType<typeof capture>>
  >();

  for (const step of trace.slice(1)) {
    const { seq, watermark, acked, delivery } = step.state;

    if (
      step.action === "State::SaveDelivery" ||
      step.action === "State::SaveSettled"
    ) {
      yield* local.transaction((tx) =>
        commitPending(tx, id, delivery === "true")
      );
    } else if (step.action === "State::Capture") {
      attempts.set(String(seq), yield* capture());
    } else if (step.action === "State::Apply") {
      const attempt = attempts.get(String(watermark));

      if (attempt === undefined) {
        return yield* Effect.die("Missing captured revision");
      }

      yield* attempt.apply;
    } else if (step.action === "State::Ack") {
      const attempt = attempts.get(String(watermark));

      if (attempt === undefined) {
        return yield* Effect.die("Missing applied revision");
      }

      yield* attempt.ack;
    } else {
      return yield* Effect.die("Unexpected outbox trace action");
    }

    const row = yield* Schema.decodeUnknownEffect(JoinOutbox)(
      local.entries.get(OUTBOX_KEY)
    );

    expect(String(row.seq)).toBe(seq);

    if (step !== trace.at(-1)) {
      expect(String(row.ackedSeq)).toBe(acked);
      expect(index.entries.has("pending:trace")).toBe(
        step.state.indexed === "true"
      );
    }
  }

  if (staleAck) {
    expect(local.entries.get(OUTBOX_KEY)).toEqual({
      seq: 2,
      wanted: true,
      ackedSeq: 0,
    });
    expect(local.alarm).toBeDefined();
    const recover = yield* capture();
    yield* recover.apply;
    yield* recover.ack;
  } else {
    expect(index.entries.has("pending:trace")).toBe(false);

    for (const attempt of attempts.values()) {
      yield* attempt.ack;
    }
  }

  expect(index.entries.get("pending-revision:trace")).toEqual({
    seq: 2,
    wanted: staleAck,
  });
  expect(local.entries.get(OUTBOX_KEY)).toEqual({
    seq: 2,
    wanted: staleAck,
    ackedSeq: 2,
  });
  expect(local.alarm).toBeUndefined();

  return yield* Effect.void;
});

const weaker = {
  Split: "OwedIsFindable",
  Unordered: "NoResurrect",
  NoRearm: "DirtyArmed",
  StaleAck: "CleanAgrees",
  SweepClear: "OwedIsFindable",
  LateWake: "Retention",
  DropExpiry: "Retention",
  ForgetClear: "NoResurrect",
};

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("join intake outbox", (test) => {
  test.effect("exhausts the bounded protocol with no queued states", () =>
    Effect.gen(function* safety() {
      const outcome = yield* check("safe");
      expect(outcome).toEqual({
        kind: "checked",
        distinct: 111_158,
        generated: 620_905,
        depth: 21,
      });
    })
  );

  for (const [model, violated] of Object.entries(weaker)) {
    test.effect(`${model} breaks ${violated}`, () =>
      Effect.gen(function* mutation() {
        const outcome = yield* check(model);

        expect(outcome).toMatchObject({
          kind: "counterexample",
          kindDetail: "invariant",
          violated: `State::${violated}`,
        });
        expect(
          outcome.kind === "counterexample" && outcome.trace.length
        ).toBeGreaterThan(0);

        if (
          outcome.kind === "counterexample" &&
          (model === "Unordered" || model === "StaleAck")
        ) {
          yield* replay(outcome.trace, model === "StaleAck");
        }
      })
    );
  }
});
