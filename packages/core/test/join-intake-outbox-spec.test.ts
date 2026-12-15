import { expect, it } from "@effect/vitest";
import { makeBarrier } from "@rat-stack/spec";
import type { Counterexample } from "@rat-stack/spec";
import { Effect, FileSystem, Path, Fiber, Schema } from "effect";

import {
  applyPendingRevision,
  commitPending,
  joinOutboxAlarm,
  OUTBOX_KEY,
  JoinOutbox,
} from "../src/join-intake-outbox.js";
import { memoryStorage } from "./fixtures/join-memory.js";
import { checkSpec, protocolLayer } from "./fixtures/protocol-spec.js";

const module = "JoinIntakeOutbox";

const check = Effect.fnUntraced(function* check(suffix: string) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.resolve(import.meta.dirname, "../spec", module);

  return yield* checkSpec({
    budget: "20 seconds",
    module,
    cfg: yield* files.readFileString(`${base}${suffix}.cfg`),
    spec: yield* files.readFileString(`${base}.tla`),
  });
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

    if (step.action === "SaveDelivery" || step.action === "SaveSettled") {
      yield* local.transaction((tx) =>
        commitPending(tx, id, delivery === "TRUE")
      );
    } else if (step.action === "Capture") {
      attempts.set(String(seq), yield* capture());
    } else if (step.action === "Apply") {
      const attempt = attempts.get(String(watermark));

      if (attempt === undefined) {
        return yield* Effect.die("Missing captured revision");
      }

      yield* attempt.apply;
    } else if (step.action === "Ack") {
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
        step.state.indexed === "TRUE"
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

it.layer(protocolLayer, { excludeTestServices: true })(
  "join intake outbox",
  (test) => {
    test.effect("exhausts the bounded protocol with no queued states", () =>
      Effect.gen(function* safety() {
        const outcome = yield* check("");
        expect(outcome.kind === "checked" && outcome.distinct).toBeGreaterThan(
          90_000
        );
        expect(outcome.kind).toBe("checked");
      })
    );

    for (const [suffix, violated] of Object.entries(weaker)) {
      test.effect(`${suffix} breaks ${violated}`, () =>
        Effect.gen(function* mutation() {
          const outcome = yield* check(suffix);

          expect(outcome).toMatchObject({
            kind: "counterexample",
            kindDetail: "invariant-violation",
            violated,
          });
          expect(
            outcome.kind === "counterexample" && outcome.trace.length
          ).toBeGreaterThan(0);

          if (
            outcome.kind === "counterexample" &&
            (suffix === "Unordered" || suffix === "StaleAck")
          ) {
            yield* replay(outcome.trace, suffix === "StaleAck");
          }
        })
      );
    }
  }
);
