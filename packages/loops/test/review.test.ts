import { make } from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";
import {
  Arbitrary,
  Cause,
  Effect,
  Layer,
  Option,
  Predicate,
  References,
  Result,
  Schema,
  Tracer,
} from "effect";
import * as TestClock from "effect/testing/TestClock";

import type {
  Classification,
  ClassifierInput,
  LoopEvent,
} from "../src/classifier.ts";
import { ClassifierUnavailable, LoopClassifier } from "../src/classifier.ts";
import { eventLoopId, selectCandidates } from "../src/decision.ts";
import {
  ImportLoop,
  Loop,
  LoopHistory,
  OpenLoop,
  RecentLoops,
  UpdateLoop,
  importedLoopId,
  partitionKey,
} from "../src/loop.ts";
import { EventDecision, LoopsLive } from "../src/model.ts";
import { LoopsOperator } from "../src/operator.ts";
import { LoopRunner, replayPage } from "../src/replay.ts";
import type { ReplayCursor } from "../src/source.ts";
import {
  EventSource,
  EventSourceUnavailable,
  compareCursors,
  replayPageSize,
} from "../src/source.ts";

const privateMarker = "fixture-private-payload";

const event = (at: number, eventId = `fixture-${at}`): LoopEvent => ({
  at,
  eventId,
  person: "fixture-owner",
  scope: "work",
  surface: "fixture",
  text: privateMarker,
  links: [],
  context: [],
});

const score = (
  action: Classification["action"],
  chosen = "new",
  pAction = 1,
  title?: string
): Classification => ({
  action,
  chosen,
  pAction,
  title,
  fits: chosen === "new" ? 0 : 1,
  candidates: chosen === "new" ? [] : [{ loopId: chosen, p: 1 }],
  model: "fixture",
  latencyMs: 0,
});

const sourceFor = (events: readonly LoopEvent[], size: number) =>
  Layer.succeed(EventSource, {
    page: Effect.fn("FixtureSource.page")(function* page(
      after: ReplayCursor | null,
      take: number
    ) {
      return yield* Effect.succeed(
        events
          .filter((row) => after === null || compareCursors(row, after) > 0)
          .slice(0, Math.min(size, take))
      );
    }),
  });

const operator = { authenticated: true } as const;

const Shift = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 128 }));

it.effect.prop(
  "keeps every live loop eligible across mixed open and close order",
  { keep: Arbitrary.schema(Shift), shift: Arbitrary.schema(Shift) },
  ({ keep, shift }) => {
    const { control, layer } = make({ manual: true });

    return Effect.gen(function* window() {
      const loops = yield* Loop;
      const recent = yield* RecentLoops;
      const indices = Array.from({ length: 129 }, (_, index) => index);
      const rotated = [...indices.slice(shift), ...indices.slice(0, shift)];
      const positions = [keep, ...rotated.filter((slot) => slot !== keep)];
      const expected = new Set<string>();

      for (const slot of positions) {
        const input = event(slot);
        const id = eventLoopId(input.eventId);
        yield* loops.send(
          id,
          new OpenLoop({ ...input, title: `Fixture ${slot}` })
        );
        expected.add(id);
      }

      yield* control.drain;
      const read = Option.getOrThrow(yield* recent.get(partitionKey(event(0))));
      expect(new Set(read.map(({ loopId }) => loopId))).toEqual(expected);

      for (const slot of rotated.toReversed()) {
        const id = eventLoopId(event(slot).eventId);

        if (slot === keep || !expected.has(id)) {
          continue;
        }

        yield* loops.send(
          id,
          new UpdateLoop({ ...event(400 + slot), action: "close" })
        );
      }

      yield* control.drain;

      const remaining = Option.getOrThrow(
        yield* recent.get(partitionKey(event(0)))
      );

      expect(
        selectCandidates(event(600), remaining).map(({ loopId }) => loopId)
      ).toEqual([eventLoopId(event(keep).eventId)]);
    }).pipe(
      Effect.provide(LoopsLive.pipe(Layer.provide(layer))),
      TestClock.withLive
    );
  },
  { arbitrary: { runs: 8 } }
);

it.effect(
  "ranks titles from the classifier and event fallback ahead of newer unrelated loops",
  () => {
    const seen: ClassifierInput[] = [];

    const classifier = LoopClassifier.fake((input) => {
      seen.push(input);

      if (input.event.at === 0) {
        return score("open", "new", 1, "Orchard survey");
      }

      return score(input.event.at < 4 ? "open" : "noise");
    });

    const domain = LoopsLive.pipe(Layer.provide(make().layer));

    const world = LoopRunner.layer().pipe(
      Layer.provideMerge(Layer.mergeAll(domain, classifier))
    );

    return Effect.gen(function* titles() {
      const runner = yield* LoopRunner;
      const loops = yield* Loop;

      const imported = {
        source: "fixture",
        externalId: "unrelated",
        ...event(0),
        opened: 0,
        title: "Workshop inventory",
        summary: "Synthetic supply count",
      };

      const importedId = importedLoopId(imported.source, imported.externalId);

      const importReceipt = yield* loops.send(
        importedId,
        new ImportLoop(imported)
      );

      const recent = yield* RecentLoops;
      yield* recent.get(partitionKey(imported), { atLeast: importReceipt });

      const fixtures = [
        event(0),
        { ...event(1), links: ["https://example.test/ceramics/kiln?hidden=1"] },
        { ...event(2), text: "   Pond liner  measurements   " },
        { ...event(3), text: "Door fittings" },
      ];

      for (const row of fixtures) {
        yield* runner.process("apply", row);
      }

      for (const [at, text, expectedTitle] of [
        [4, "survey", "Orchard survey"],
        [5, "ceramics kiln", "example.test/ceramics/kiln"],
        [6, "pond liner", "Pond liner measurements"],
      ] as const) {
        yield* runner.process("apply", { ...event(at), text });
        const call = seen.at(-1);
        expect(call?.candidates[0]?.title).toBe(expectedTitle);
        expect(
          call?.candidates.find(({ loopId }) => loopId === importedId)?.summary
        ).toBe("Synthetic supply count");
      }
    }).pipe(
      Effect.provide(world),
      Effect.provideService(LoopsOperator, operator),
      TestClock.withLive
    );
  }
);

const Changes = Schema.Literals(["none", "newer", "closed"]);

for (const changed of Changes.literals) {
  it.effect(
    `refinement distinguishes applied from targets that closed or advanced: ${changed}`,
    () => {
      const id = eventLoopId(event(0).eventId);
      let calls = 0;
      const domain = LoopsLive.pipe(Layer.provide(make().layer));

      const classifier = LoopClassifier.fake(({ candidates }) => {
        calls += 1;
        const [target] = candidates;

        return target === undefined
          ? score("open")
          : score("advance", target.loopId, calls === 2 ? 0.6 : 1);
      });

      const world = LoopRunner.layer().pipe(
        Layer.provideMerge(Layer.mergeAll(domain, classifier))
      );

      return Effect.gen(function* refine() {
        const runner = yield* LoopRunner;
        const loops = yield* Loop;
        const input = event(1);
        yield* runner.process("apply", event(0));
        expect((yield* runner.process("apply", input)).decision.kind).toBe(
          "Escalate"
        );

        if (changed !== "none") {
          yield* loops.send(
            id,
            new UpdateLoop({
              ...event(2),
              action: changed === "closed" ? "close" : "advance",
            })
          );
        }

        const expected = changed === "none" ? "applied" : "stale";
        const result = yield* runner.process("apply", input, "refine");
        expect(result).toEqual({
          decision: { kind: "Update", loopId: id, action: "advance" },
          application: expected,
        });
        expect(yield* runner.process("apply", input, "refine")).toEqual(result);
        const state = yield* loops.get(id);
        expect(state.eventIds.includes(input.eventId)).toBe(changed === "none");
        expect(calls).toBe(3);
      }).pipe(Effect.provide(world), TestClock.withLive);
    }
  );
}

it.effect(
  "keeps cursor order for equal timestamps across page boundaries",
  () => {
    const events = [
      event(4, "fixture-a"),
      event(4, "fixture-aa"),
      event(4, "fixture-b"),
    ];

    const domain = LoopsLive.pipe(Layer.provide(make().layer));

    const world = LoopRunner.layer().pipe(
      Layer.provide(
        Layer.mergeAll(
          domain,
          LoopClassifier.fake(() => score("noise"))
        )
      )
    );

    return Effect.gen(function* cursorOrder() {
      const first = yield* replayPage("shadow", null);
      const second = yield* replayPage("shadow", first.cursor);
      const third = yield* replayPage("shadow", second.cursor);
      const end = yield* replayPage("shadow", third.cursor);
      expect([first.cursor, second.cursor, third.cursor]).toEqual(
        events.map(({ at, eventId }) => ({ at, eventId }))
      );
      expect(end).toMatchObject({ done: true, cursor: third.cursor });
    }).pipe(
      Effect.provide(Layer.mergeAll(world, sourceFor(events, 1))),
      TestClock.withLive
    );
  }
);

const invalidPages = {
  oversized: Array.from({ length: replayPageSize + 1 }, (_, index) =>
    event(index)
  ),
  duplicate: [event(0), event(0)],
  "reused-id": [event(0), event(1, event(0).eventId)],
  "out-of-order": [event(1), event(0)],
};

for (const [kind, input] of Object.entries(invalidPages)) {
  it.effect(
    `refuses malformed pages before storing any decision: ${kind}`,
    () => {
      const source = Layer.succeed(EventSource, {
        page: Effect.fn("FixtureSource.invalidPage")(function* page() {
          return yield* Effect.succeed(input);
        }),
      });

      const domain = LoopsLive.pipe(Layer.provide(make().layer));
      let calls = 0;

      const classifier = LoopClassifier.fake(() => {
        calls += 1;

        return score("open");
      });

      const world = LoopRunner.layer().pipe(
        Layer.provideMerge(Layer.mergeAll(domain, classifier, source))
      );

      return Effect.gen(function* badPage() {
        const result = yield* Effect.result(replayPage("apply", null));
        const records = yield* EventDecision;

        const rows = yield* Effect.forEach(({ eventId }: LoopEvent) =>
          records.get(JSON.stringify(["apply", eventId]))
        )(input);

        expect(rows.every((row) => row === null)).toBe(true);
        expect(calls).toBe(0);
        expect(Result.isFailure(result) && result.failure._tag).toBe(
          "InvalidEventPage"
        );
      }).pipe(Effect.provide(world), TestClock.withLive);
    }
  );
}

const Fault = Schema.Literals(["before-write", "before-catch-up", "mid-page"]);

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

const expectPrivateFailure = (
  spans: readonly Tracer.NativeSpan[],
  name: string
) => {
  const failed = spans.findLast((span) => span.name === name);
  expect(failed?.attributes.size).toBe(0);

  if (
    failed === undefined ||
    !Predicate.isTagged(failed.status, "Ended") ||
    !Predicate.isTagged(failed.status.exit, "Failure")
  ) {
    expect.unreachable("Expected a finished failure span");
  }

  const { cause } = failed.status.exit;
  expect(Cause.pretty(cause)).toContain("Loop operation failed");
  expect(Cause.pretty(cause)).not.toContain(privateMarker);
  expect(JSON.stringify(cause)).not.toContain(privateMarker);
};

for (const fault of Fault.literals) {
  it.effect.prop(
    `retries from the acknowledged cursor: ${fault}`,
    { span: Arbitrary.schema(Shift) },
    ({ span }) => {
      const count = 5 + (span % 3);
      const events = Array.from({ length: count }, (_, index) => event(index));
      const failAt = fault === "mid-page" ? 3 : 1;
      const target = eventLoopId(event(failAt).eventId);
      const { control, layer } = make({ manual: true });
      const domain = LoopsLive.pipe(Layer.provide(layer));
      let armed = true;
      const scored = new Map<string, number>();

      const classifier = LoopClassifier.fake(({ event: row }) => {
        scored.set(row.eventId, (scored.get(row.eventId) ?? 0) + 1);

        return score("open");
      });

      const { spans, tracer } = recordTraces();

      const runner = Layer.effect(
        LoopRunner,
        LoopRunner.make().pipe(
          Effect.updateService(Loop, (actual) => ({
            ...actual,
            send: (...args) => {
              const [id] = args;

              if (armed && fault !== "before-catch-up" && id === target) {
                armed = false;

                return Effect.die(privateMarker);
              }

              return actual.send(...args);
            },
          })),
          Effect.updateService(RecentLoops, (actual) => ({
            ...actual,
            get: (key, options) => {
              if (options?.atLeast === undefined) {
                return actual.get(key, options);
              }

              if (
                armed &&
                fault === "before-catch-up" &&
                options.atLeast.stream.includes("fixture-1")
              ) {
                armed = false;

                return Effect.die(privateMarker);
              }

              return Effect.andThen(control.drain, actual.get(key, options));
            },
          }))
        )
      );

      const world = runner.pipe(
        Layer.provideMerge(
          Layer.mergeAll(domain, classifier, sourceFor(events, 4))
        )
      );

      return Effect.gen(function* recover() {
        const loops = yield* Loop;
        const history = yield* LoopHistory;
        const records = yield* EventDecision;
        const recent = yield* RecentLoops;
        const initial = event(0);
        const checkpoint = { at: initial.at, eventId: initial.eventId };
        const service = yield* LoopRunner;
        yield* service.process("apply", initial);

        const failure = yield* Effect.flip(
          replayPage("apply", checkpoint).pipe(
            Effect.provideService(Tracer.Tracer, tracer)
          )
        );

        expect(failure._tag).toBe("LoopStorageUnavailable");
        expect(failure).toMatchObject({
          operation: fault === "before-catch-up" ? "catch-up" : "write",
        });
        expectPrivateFailure(spans, "LoopRunner.process");
        expectPrivateFailure(spans, "Loops.replayPage");
        const { eventId } = event(failAt);
        expect(
          (yield* records.get(JSON.stringify(["apply", eventId])))?.decision
            .kind
        ).toBe("Open");
        const afterFault = yield* loops.get(target);
        expect(afterFault.summary !== null).toBe(fault === "before-catch-up");

        const index = Option.getOrThrow(
          yield* recent.get(partitionKey(initial))
        );

        expect(index.some(({ loopId }) => loopId === target)).toBe(false);

        const resumed = yield* replayPage("apply", checkpoint);
        const last = yield* replayPage("apply", resumed.cursor);
        const end = yield* replayPage("apply", last.cursor);
        expect(end).toMatchObject({
          done: true,
          cursor: { at: count - 1, eventId: `fixture-${count - 1}` },
        });
        expect([...scored.entries()]).toEqual(
          events.map((row) => [row.eventId, 1])
        );

        for (const row of events) {
          const id = eventLoopId(row.eventId);
          const state = yield* loops.get(id);
          const { entries } = yield* history.list(Loop.ref(id), { take: 10 });
          expect(state.eventIds).toEqual([row.eventId]);
          expect(entries).toHaveLength(1);
          expect(entries[0]?.event._tag).toBe("LoopOpened");
          expect(entries[0]?.event).toMatchObject({
            evidence: { eventId: row.eventId },
          });
        }
      }).pipe(
        Effect.provide(world),
        Effect.provideService(LoopsOperator, operator),
        TestClock.withLive
      );
    },
    { arbitrary: { runs: 5 } }
  );
}

it.effect(
  "traces opens and updates without content and hides classifier and source failure payloads",
  () => {
    const { spans, tracer } = recordTraces();
    const domain = LoopsLive.pipe(Layer.provide(make().layer));

    const classifier = Layer.succeed(LoopClassifier, {
      classify: Effect.fn("FixtureClassifier.classify")(function* classify({
        event: row,
        candidates,
      }: ClassifierInput) {
        const [target] = candidates;

        if (row.at === 2) {
          return yield* Effect.die(privateMarker);
        }

        if (row.at === 3) {
          return yield* new ClassifierUnavailable();
        }

        return target === undefined
          ? score("open", "new", 1, privateMarker)
          : score("waiting", target.loopId);
      }),
    });

    const badSource = Layer.succeed(EventSource, {
      page: Effect.fn("FixtureSource.fault")(function* page() {
        return yield* Effect.die(privateMarker);
      }),
    });

    const unavailableSource = Layer.succeed(EventSource, {
      page: Effect.fn("FixtureSource.unavailable")(function* page() {
        return yield* new EventSourceUnavailable();
      }),
    });

    const world = LoopRunner.layer().pipe(
      Layer.provide(Layer.mergeAll(domain, classifier))
    );

    return Effect.gen(function* privacy() {
      const runner = yield* LoopRunner;

      const attempt = Effect.gen(function* attempt() {
        yield* runner.process("apply", event(0));
        yield* runner.process("apply", event(1));

        for (const at of [2, 3]) {
          expect(
            (yield* Effect.flip(runner.process("apply", event(at))))._tag
          ).toBe("ClassifierUnavailable");
          expectPrivateFailure(spans, "LoopRunner.process");
        }

        for (const source of [badSource, unavailableSource]) {
          const failure = yield* Effect.flip(
            replayPage("apply", null).pipe(Effect.provide(source))
          );

          expect(failure._tag).toBe("EventSourceUnavailable");
          expectPrivateFailure(spans, "Loops.replayPage");
        }
      });

      yield* attempt.pipe(
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.provideService(References.TracerSpanAnnotations, {
          inherited: privateMarker,
        })
      );
      expect(spans.map(({ name }) => name)).toEqual([
        "LoopRunner.process",
        "LoopRunner.process",
        "LoopRunner.process",
        "LoopRunner.process",
        "Loops.replayPage",
        "Loops.replayPage",
      ]);
      expect(
        spans
          .slice(0, 2)
          .map(({ attributes }) => Object.fromEntries(attributes))
      ).toEqual([
        { "loops.outcome": "Open", "loops.application": "applied" },
        { "loops.outcome": "Update", "loops.application": "applied" },
      ]);

      for (const { status } of spans.slice(0, 2)) {
        if (
          !Predicate.isTagged(status, "Ended") ||
          !Predicate.isTagged(status.exit, "Success")
        ) {
          expect.unreachable("Expected a finished success span");
        }

        expect(status.exit.value).toBeUndefined();
      }
    }).pipe(Effect.provide(world), TestClock.withLive);
  }
);
