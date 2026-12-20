import { make } from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";
import {
  Arbitrary,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";
import * as TestClock from "effect/testing/TestClock";

import type {
  CandidateLoop,
  Classification,
  ClassifierInput,
  LoopEvent,
} from "../src/classifier.ts";
import { LoopClassifier, Scope } from "../src/classifier.ts";
import {
  decide,
  defaultThresholds,
  eventLoopId,
  selectCandidates,
} from "../src/decision.ts";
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
import { compareCursors, EventSource } from "../src/source.ts";

const event = (
  at: number,
  person = "fixture-owner",
  scope: LoopEvent["scope"] = "work"
): LoopEvent => ({
  eventId: `fixture-event-${at}`,
  surface: "synthetic-backfill",
  person,
  scope,
  at,
  text: "synthetic message marker",
  links: ["https://example.test/fixture"],
  context: [{ role: "fixture-role", at, text: "synthetic context marker" }],
});

const score = (
  action: Classification["action"],
  chosen = "new",
  pAction = 1
): Classification => ({
  action,
  chosen,
  pAction,
  fits: chosen === "new" ? 0 : 1,
  candidates: chosen === "new" ? [] : [{ loopId: chosen, p: 1 }],
  model: "fixture-model",
  latencyMs: 0,
});

const world = (
  classify: (input: ClassifierInput) => Classification = () => score("noise")
) => {
  const domain = LoopsLive.pipe(Layer.provide(make().layer));

  return LoopRunner.layer().pipe(
    Layer.provideMerge(Layer.mergeAll(domain, LoopClassifier.fake(classify)))
  );
};

const operator = { authenticated: true } as const;

const Person = Schema.Literals(["fixture-a", "fixture-b", "fixture-c"]);

const Owners = Schema.Array(
  Schema.Struct({ person: Person, scope: Scope })
).check(Schema.isMinLength(32), Schema.isMaxLength(40));

it.prop(
  "prefilters mixed owners before matching or capping candidates",
  {
    owners: Arbitrary.schema(Owners),
    person: Arbitrary.schema(Person),
    scope: Arbitrary.schema(Scope),
  },
  ({ owners, person, scope }) => {
    const olderSameOwner = Array.from({ length: 21 }, (_, at) => ({
      person,
      scope,
      at,
    }));

    const loops = [
      ...olderSameOwner,
      ...owners.map((owner, at) => ({ ...owner, at: at + 21 })),
    ].map((owner, index): CandidateLoop => ({
      loopId: `fixture-loop-${index}`,
      person: owner.person,
      scope: owner.scope,
      title: "fixture title",
      state: "open",
      opened: owner.at,
      updated: owner.at,
    }));

    const result = selectCandidates(event(100, person, scope), loops);
    expect(result).toHaveLength(20);
    expect(result.map(({ updated }) => updated)).toEqual(
      [
        ...olderSameOwner,
        ...owners.flatMap((owner, at) =>
          owner.person === person && owner.scope === scope
            ? [{ ...owner, at: at + 21 }]
            : []
        ),
      ]
        .map(({ at }) => at)
        .toReversed()
        .slice(0, 20)
    );
    expect(
      result.every((loop) => loop.person === person && loop.scope === scope)
    ).toBe(true);
  }
);

const Hundredths = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 100 })
);

it.prop(
  "uses one high-bar event to close, escalates the band, and never acts on noise",
  { hundredths: Arbitrary.schema(Hundredths) },
  ({ hundredths }) => {
    const input = event(1);
    const loopId = "fixture-target";

    const candidates: readonly CandidateLoop[] = [
      {
        loopId,
        person: input.person,
        scope: input.scope,
        title: "fixture",
        state: "open",
        opened: 0,
        updated: 0,
      },
    ];

    const probability = hundredths / 100;

    const cases = [
      ["open", "new", 75, "Open"],
      ["close", loopId, 95, "Update"],
      ["advance", loopId, 70, "Update"],
      ["waiting", loopId, 75, "Update"],
    ] as const;

    for (const [action, chosen, bar, outcome] of cases) {
      const result = decide(
        input,
        candidates,
        score(action, chosen, probability),
        defaultThresholds
      );

      if (hundredths < 50) {
        expect(result.kind).toBe("Ignore");
      } else {
        expect(result.kind).toBe(hundredths < bar ? "Escalate" : outcome);
      }
    }

    expect(
      decide(
        input,
        candidates,
        score("noise", loopId, probability),
        defaultThresholds
      )
    ).toEqual({ kind: "Noise" });
  }
);

const Actions = Schema.Array(
  Schema.Literals(["advance", "waiting", "close"])
).check(Schema.isMinLength(1), Schema.isMaxLength(12));

it.effect.prop(
  "keeps each accepted evidence ID and rebuilds the loop from its history",
  { actions: Arbitrary.schema(Actions) },
  ({ actions }) =>
    Effect.gen(function* checkHistory() {
      const loops = yield* Loop;
      const history = yield* LoopHistory;
      const initial = event(0);
      const id = eventLoopId(initial.eventId);

      let receipt = yield* loops.send(
        id,
        new OpenLoop({ ...initial, title: "Fixture loop" })
      );

      const expectedIds = [initial.eventId];
      let expectedState: CandidateLoop["state"] = "open";
      let updated = 0;

      for (const [index, action] of actions.entries()) {
        const { at, eventId, person, scope } = event(index + 1);
        const command = new UpdateLoop({ at, eventId, person, scope, action });

        if (expectedState === "closed") {
          const failure = yield* Effect.flip(loops.send(id, command));
          expect(failure._tag).toBe("StaleLoopUpdate");
        } else {
          receipt = yield* loops.send(id, command);
          yield* loops.send(id, command);
          expectedIds.push(eventId);
          updated = at;

          if (action === "close") {
            expectedState = "closed";
          } else {
            expectedState = action === "waiting" ? "waiting" : "open";
          }
        }

        const state = yield* loops.get(id);
        const read = yield* history.get(Loop.ref(id), { atLeast: receipt });
        expect(Option.getOrThrow(read)).toEqual(state.summary);
        expect(state.summary).toMatchObject({
          state: expectedState,
          updated,
          opened: 0,
          person,
          scope,
          title: "Fixture loop",
        });
        const { entries } = yield* history.list(Loop.ref(id), { take: 25 });
        expect(
          entries.map(({ event: fact }) => {
            if (Predicate.isTagged(fact, "LoopChanged")) {
              return fact.eventId;
            }

            return "eventId" in fact.evidence
              ? fact.evidence.eventId
              : "unexpected-import";
          })
        ).toEqual(expectedIds);
      }
    }).pipe(
      Effect.provideService(LoopsOperator, operator),
      Effect.provide(world()),
      TestClock.withLive
    ),
  { arbitrary: { runs: 30 } }
);

const loadEvents = (events: readonly LoopEvent[], size: number) =>
  Layer.succeed(EventSource, {
    page: Effect.fn("FixtureEventSource.page")(function* page(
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

const runPages = Effect.fnUntraced(function* runPages(
  start: ReplayCursor | null
) {
  let cursor = start;

  for (let pageNumber = 0; pageNumber < 25; pageNumber += 1) {
    const page = yield* replayPage("apply", cursor);
    ({ cursor } = page);

    if (page.done) {
      return cursor;
    }
  }

  return yield* Effect.die("Fixture replay did not finish.");
});

it.effect.prop(
  "replay and cursor resume preserve the first decisions and transition history",
  { actions: Arbitrary.schema(Actions) },
  ({ actions }) => {
    const events = Array.from({ length: actions.length + 1 }, (_, index) =>
      event(index)
    );

    const id = eventLoopId(event(0).eventId);

    const classify = ({ event: row, candidates }: ClassifierInput) => {
      const action = actions[row.at - 1];

      if (action === undefined) {
        return score("open");
      }

      const [target] = candidates;

      return target === undefined
        ? score("noise")
        : score(action, target.loopId);
    };

    const read = Effect.fnUntraced(function* read() {
      const history = yield* LoopHistory;
      const { entries } = yield* history.list(Loop.ref(id), { take: 25 });

      return entries.map(({ event: fact }) => fact);
    });

    return Effect.gen(function* checkReplay() {
      const full = yield* Effect.gen(function* fullReplay() {
        const cursor = yield* runPages(null);
        const history = yield* read();

        return { cursor, history };
      }).pipe(
        Effect.provide(Layer.mergeAll(world(classify), loadEvents(events, 128)))
      );

      let calls = 0;

      const resumed = yield* Effect.gen(function* resumedReplay() {
        const first = yield* replayPage("apply", null);
        const cursor = yield* runPages(first.cursor);
        const history = yield* read();
        expect(calls).toBe(events.length);
        yield* runPages(null);
        expect(calls).toBe(events.length);
        expect(yield* read()).toEqual(history);

        return { cursor, history };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            world((input) => {
              calls += 1;

              return classify(input);
            }),
            loadEvents(events, 1)
          )
        )
      );

      const closeIndex = actions.indexOf("close");
      expect(full.history).toHaveLength(
        closeIndex === -1 ? events.length : closeIndex + 2
      );
      expect(resumed).toEqual(full);
      expect(full.cursor).toEqual({
        at: actions.length,
        eventId: `fixture-event-${actions.length}`,
      });
    }).pipe(Effect.provideService(LoopsOperator, operator), TestClock.withLive);
  },
  { arbitrary: { runs: 20 } }
);

it.effect.prop(
  "shadow records one decision without writing to loop streams",
  { offset: Arbitrary.schema(Hundredths) },
  ({ offset }) => {
    const input = event(offset);
    const id = eventLoopId(input.eventId);
    let calls = 0;

    return Effect.gen(function* shadow() {
      const loops = yield* Loop;
      const records = yield* EventDecision;
      const first = yield* replayPage("shadow", null);
      const repeated = yield* replayPage("shadow", null);
      expect(repeated).toEqual(first);
      expect(calls).toBe(1);
      expect(first.decisions).toEqual([
        { kind: "Open", loopId: id, title: "example.test/fixture" },
      ]);
      expect((yield* loops.get(id)).summary).toBeNull();

      const record = yield* records.get(
        JSON.stringify(["shadow", input.eventId])
      );

      expect(record).toEqual({
        eventId: input.eventId,
        person: input.person,
        scope: input.scope,
        at: input.at,
        decision: first.decisions[0],
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          world(() => {
            calls += 1;

            return score("open");
          }),
          loadEvents([input], 1)
        )
      ),
      TestClock.withLive
    );
  },
  { arbitrary: { runs: 20 } }
);

it.effect(
  "refines an escalation through the same classifier port without losing the original verdict",
  () => {
    const input = event(1);
    let calls = 0;

    return Effect.gen(function* refine() {
      const runner = yield* LoopRunner;
      const loops = yield* Loop;

      const escalation = {
        decision: { kind: "Escalate", action: "open", candidateIds: [] },
        application: "not-requested",
      };

      expect(yield* runner.process("apply", input)).toEqual(escalation);
      expect(yield* runner.process("apply", input)).toEqual(escalation);
      expect(calls).toBe(1);

      const id = eventLoopId(input.eventId);
      expect((yield* loops.get(id)).summary).toBeNull();

      const applied = {
        decision: { kind: "Open", loopId: id, title: "example.test/fixture" },
        application: "applied",
      };

      expect(yield* runner.process("apply", input, "refine")).toEqual(applied);
      expect(yield* runner.process("apply", input, "refine")).toEqual(applied);
      expect(calls).toBe(2);
      expect((yield* loops.get(id)).summary?.state).toBe("open");
    }).pipe(
      Effect.provide(
        world(() => {
          calls += 1;

          return score("open", "new", calls === 1 ? 0.6 : 1);
        })
      ),
      TestClock.withLive
    );
  }
);

it.effect(
  "classifies only the requested partition, refuses incomplete ownership, and traces outcomes without data",
  () => {
    const calls: ClassifierInput[] = [];

    return Effect.gen(function* privateClassification() {
      const loops = yield* Loop;
      const recent = yield* RecentLoops;
      const runner = yield* LoopRunner;
      const input = event(10);

      for (const [key, person, scope] of [
        ["mine", input.person, input.scope],
        ["other-person", "fixture-other-owner", input.scope],
        ["other-scope", input.person, "family"],
      ] as const) {
        const externalId = `fixture-${key}`;
        const source = "fixture-ledger";
        const id = importedLoopId(source, externalId);

        const opening = {
          source,
          externalId,
          person,
          scope,
          title: "synthetic title marker",
          opened: 0,
          projectId: "fixture-project",
        };

        const receipt = yield* loops.send(id, new ImportLoop(opening));
        yield* recent.get(partitionKey(opening), { atLeast: receipt });

        const retry = yield* loops.send(
          id,
          new ImportLoop({ ...opening, title: "synthetic changed title" })
        );

        expect(retry.events).toEqual([]);
      }

      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const attempt = Effect.gen(function* attempt() {
        yield* runner.process("apply", input);

        const unowned = yield* Effect.flip(
          runner.process("apply", { ...input, person: " " })
        );

        const scopeless = yield* Effect.flip(
          runner.process("apply", { ...input, scope: undefined })
        );

        expect(unowned._tag).toBe("InvalidLoopEvent");
        expect(scopeless._tag).toBe("InvalidLoopEvent");
      });

      yield* attempt.pipe(Effect.provideService(Tracer.Tracer, tracer));
      expect(calls).toHaveLength(1);
      expect(calls[0]?.candidates).toMatchObject([
        {
          person: input.person,
          scope: input.scope,
          title: "synthetic title marker",
        },
      ]);
      expect(
        spans.map((span) => [
          span.name,
          [...span.attributes.entries()],
          Predicate.isTagged(span.status, "Ended") && span.status.exit._tag,
        ])
      ).toEqual([
        [
          "LoopRunner.process",
          [
            ["loops.outcome", "Noise"],
            ["loops.application", "not-requested"],
          ],
          "Success",
        ],
        ["LoopRunner.process", [], "Failure"],
        ["LoopRunner.process", [], "Failure"],
      ]);
    }).pipe(
      Effect.provideService(LoopsOperator, operator),
      Effect.provide(
        world((input) => {
          calls.push(input);

          return score("noise");
        })
      ),
      TestClock.withLive
    );
  }
);
