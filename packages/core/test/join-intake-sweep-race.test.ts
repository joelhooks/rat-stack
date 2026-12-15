import { expect, it } from "@effect/vitest";
import { makeBarrier, replayTrace } from "@rat-stack/spec";
import type { TraceDriver } from "@rat-stack/spec";
import {
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Ref,
  Schema,
} from "effect";

import { IntakeErasure } from "../src/intake-erase.js";
import { ContactRefSchema } from "../src/intake-events.js";
import { IntakeSweep } from "../src/intake-sweep.js";
import { JoinContactStore } from "../src/join-contact-store.js";
import { checkSpec, protocolLayer } from "./fixtures/protocol-spec.js";
import { makeScriptedIntakeEvents } from "./fixtures/scripted-intake-events.js";
import { scriptedIntakeLayer } from "./fixtures/scripted-intake.js";

const module = "JoinIntakeSweepRace";

const submissionId = "sweep-submission";

const check = Effect.fnUntraced(function* check(
  suffix: "" | "CrashWindow" | "Unversioned"
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.resolve(import.meta.dirname, "../spec", module);

  return yield* checkSpec({
    budget: "20 seconds",
    cfg: yield* files.readFileString(`${base}${suffix}.cfg`),
    module,
    spec: yield* files.readFileString(`${base}.tla`),
  });
});

type Barrier = Effect.Success<ReturnType<typeof makeBarrier>>;

const advance =
  <A>(fiber: Fiber.Fiber<A>, current: Barrier, next: Barrier) =>
  () =>
    current.release.pipe(
      Effect.andThen(next.awaitArrival),
      Effect.raceFirst(
        Fiber.join(fiber).pipe(
          Effect.andThen(
            Effect.die("intake operation ended before the next trace step")
          )
        )
      )
    );

const startRace = Effect.fnUntraced(function* startRace(guarded: boolean) {
  const preMark = yield* makeBarrier();
  const storeMarker = yield* makeBarrier();
  const postMark = yield* makeBarrier();
  const deleteFails = yield* makeBarrier();
  const returnPending = yield* makeBarrier();
  const select = yield* makeBarrier();
  const idle = yield* makeBarrier();
  const readEmpty = yield* makeBarrier();
  const cleanup = yield* makeBarrier();

  const stored = yield* JoinContactStore.pipe(
    Effect.provide(JoinContactStore.testLayer)
  );

  const contactRef =
    yield* Schema.decodeEffect(ContactRefSchema)("sweep-contact");

  yield* stored.save({
    agentRef: "agent",
    clientBucket: { ipHash: "ip", uaHash: "ua" },
    contactRef,
    email: "contact@example.test",
    hold: true,
    score: 0,
    signals: [],
    state: "held",
    submissionId,
    ticket: "ticket",
  });

  const index = yield* Ref.make({ indexed: false, version: 0 });

  const mark = Ref.update(index, ({ version }) => ({
    indexed: true,
    version: version + 1,
  }));

  const unavailable = yield* Ref.make(true);
  const attempts = yield* Ref.make(0);

  const contacts = JoinContactStore.of({
    ...stored,
    requestErase: Effect.fnUntraced(function* requestErase(id: string) {
      yield* preMark.arrive;
      yield* mark;
      yield* storeMarker.arrive;
      const marker = yield* stored.requestErase(id);
      yield* postMark.arrive;
      yield* mark;

      return marker;
    }),
    erase: Effect.fnUntraced(function* erase(id: string) {
      yield* deleteFails.arrive;
      yield* Ref.update(attempts, (n) => n + 1);

      if (yield* Ref.get(unavailable)) {
        return yield* Effect.die("contact deletion unavailable");
      }

      yield* stored.erase(id);

      return yield* mark;
    }),
    completeErasure: Effect.fnUntraced(function* completeErasure(id: string) {
      yield* stored.completeErasure(id);
      yield* Ref.update(index, (entry) => ({ ...entry, indexed: false }));
    }),
  });

  const events = yield* makeScriptedIntakeEvents({
    erase: () => returnPending.arrive,
  });

  const services = yield* Layer.build(
    Layer.merge(IntakeErasure.layer, IntakeSweep.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(JoinContactStore, contacts),
          events.layer,
          scriptedIntakeLayer()
        )
      )
    )
  );

  const eraser = Context.get(services, IntakeErasure);
  const sweeper = Context.get(services, IntakeSweep);

  const sweep = Effect.gen(function* sweep() {
    yield* select.arrive;
    const selected = yield* Ref.get(index);

    if (!selected.indexed) {
      return yield* Effect.undefined;
    }

    yield* idle.arrive;
    const counts = yield* sweeper.sweep([submissionId]);
    yield* readEmpty.arrive;
    const contact = yield* contacts.read(submissionId);

    if (
      contact?.pending === undefined &&
      (yield* contacts.readErasure(submissionId)) === undefined
    ) {
      yield* cleanup.arrive;
      yield* Ref.update(index, (current) =>
        guarded && current.version !== selected.version
          ? current
          : { ...current, indexed: false }
      );
    }

    return counts;
  });

  const erasing = yield* Effect.forkScoped(
    eraser.erase([submissionId]).pipe(Effect.orDie)
  );

  const sweeping = yield* Effect.forkScoped(sweep.pipe(Effect.orDie));

  const observe = Effect.gen(function* observe() {
    const entry = yield* Ref.get(index);
    const marker = yield* stored.readErasure(submissionId);

    return { ...entry, marker: marker !== undefined };
  });

  const driver: TraceDriver<Effect.Success<typeof observe>> = {
    actions: new Map([
      ["PreMark", advance(erasing, preMark, storeMarker)],
      ["Select", advance(sweeping, select, idle)],
      ["Idle", advance(sweeping, idle, readEmpty)],
      ["ReadEmpty", advance(sweeping, readEmpty, cleanup)],
      ["StoreMarker", advance(erasing, storeMarker, postMark)],
      ["PostMark", advance(erasing, postMark, deleteFails)],
      ["DeleteFails", advance(erasing, deleteFails, returnPending)],
      [
        "ReturnPending",
        Effect.fnUntraced(function* pending() {
          yield* returnPending.release;
          const counts = yield* Fiber.join(erasing);
          expect(counts.pending).toBe(1);
        }),
      ],
      [
        "Cleanup",
        Effect.fnUntraced(function* clear() {
          yield* cleanup.release;
          const counts = yield* Fiber.join(sweeping);
          expect(counts?.idle).toBe(1);
        }),
      ],
    ]),
    observe,
    project: ({ state }) => ({
      indexed: state.indexed === "TRUE",
      marker: state.marker === "TRUE",
      version: Number(state.version),
    }),
  };

  const recover = Effect.gen(function* recover() {
    expect(yield* events.eraseCalls).toEqual([contactRef]);
    expect(yield* Ref.get(attempts)).toBe(1);
    yield* Ref.set(unavailable, false);
    yield* Ref.set(attempts, 0);
    const counts = yield* sweep;

    return {
      attempts: yield* Ref.get(attempts),
      counts,
      state: yield* observe,
    };
  });

  return { driver, recover };
});

const prefix = ["PreMark", "Select", "Idle", "ReadEmpty", "StoreMarker"];

it.layer(protocolLayer, { excludeTestServices: true })(
  "join intake sweep cleanup",
  (test) => {
    test.effect(
      "clearing only the selected version keeps returned pending erasures findable",
      () =>
        Effect.gen(function* guardedSafety() {
          const result = yield* check("");
          expect(result).toMatchObject({ kind: "checked" });
          expect(
            result.kind === "checked" && result.distinct
          ).toBeGreaterThanOrEqual(34);
        })
    );

    test.effect(
      "a crash before the second mark can strand a marker even with versioned cleanup",
      () =>
        Effect.gen(function* crashWindow() {
          const result = yield* check("CrashWindow");
          expect(result).toMatchObject({
            kind: "counterexample",
            kindDetail: "invariant-violation",
            violated: "CrashOrReturnFindable",
          });

          if (result.kind === "counterexample") {
            expect(result.trace.slice(1).map((step) => step.action)).toEqual([
              ...prefix,
              "StopBeforePostMark",
              "Cleanup",
            ]);
            expect(result.trace.at(-1)?.state).toMatchObject({
              indexed: "FALSE",
              marker: "TRUE",
            });
          }
        })
    );

    test.effect(
      "the same stale cleanup loses the next erase retry only without the version guard",
      () =>
        Effect.gen(function* replayCleanup() {
          const result = yield* check("Unversioned");
          expect(result).toMatchObject({
            kind: "counterexample",
            kindDetail: "invariant-violation",
            violated: "ReturnedPendingFindable",
          });

          if (result.kind !== "counterexample") {
            return;
          }

          const { trace } = result;
          expect(trace.slice(1).map((step) => step.action)).toEqual([
            ...prefix,
            "PostMark",
            "DeleteFails",
            "ReturnPending",
            "Cleanup",
          ]);

          const unguarded = yield* startRace(false);
          yield* replayTrace(trace, unguarded.driver);
          expect(yield* unguarded.driver.observe).toMatchObject({
            indexed: false,
            marker: true,
          });
          expect(yield* unguarded.recover).toMatchObject({
            attempts: 0,
            state: { indexed: false, marker: true },
          });

          const guarded = yield* startRace(true);

          const divergence = yield* replayTrace(trace, guarded.driver).pipe(
            Effect.catchTag("TraceDivergence", Effect.succeed)
          );

          expect(yield* guarded.driver.observe).toMatchObject({
            indexed: true,
            marker: true,
          });
          expect(divergence).toMatchObject({
            actual: { indexed: true, marker: true },
            expected: { indexed: false, marker: true },
            index: trace.length - 1,
          });
          expect(yield* guarded.recover).toMatchObject({
            attempts: 1,
            counts: { erased: 1 },
            state: { indexed: false, marker: false },
          });
        })
    );
  }
);
