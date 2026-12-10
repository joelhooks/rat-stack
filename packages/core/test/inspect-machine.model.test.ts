import { describe, expect, it } from "@effect/vitest";
import {
  createEffectActor,
  EffectFailure,
  join,
  send,
  sendAndAwait,
  waitFor,
} from "@xstate/effect";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Match,
  Option,
  Result,
  Schema,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";
import type { SnapshotFrom } from "xstate";
import { getPathsFromEvents, getShortestPaths } from "xstate/graph";

import { FileInspector } from "../src/file-inspector.js";
import {
  inspectMachine,
  inspectOutcome,
  runInspectMachine,
} from "../src/inspect-machine.js";
import type { InspectOutcome } from "../src/inspect-machine.js";
import {
  FileStatsError,
  FileStatsFailure,
  FileStatsSchema,
} from "../src/stats.js";

const Scenario = Schema.Struct({
  reason: FileStatsFailure,
  stats: FileStatsSchema,
});

const Command = Schema.Literals(["succeed", "fail", "probe"]);

const maxProbes = 30;

const probeCount = Schema.Int.check(
  Schema.isBetween({ maximum: maxProbes, minimum: 0 })
);

const commands = Arbitrary.array(Arbitrary.schema(Command), { maxLength: 30 });

type InspectionScenario = typeof Scenario.Type;

type InspectionCommand = typeof Command.Type;

const outcomesFor = ({ stats, reason }: InspectionScenario) =>
  ({
    failure: inspectOutcome.Unreadable({
      cause: Cause.fail(new FileStatsError({ path: stats.path, reason })),
    }),
    success: inspectOutcome.Inspected({ stats }),
  }) satisfies { failure: InspectOutcome; success: InspectOutcome };

const eventsFor = (scenario: InspectionScenario) => {
  const { failure, success } = outcomesFor(scenario);
  const invocation = inspectMachine.states.reading?.invoke[0];

  if (invocation === undefined) {
    throw new Error("inspection must invoke its work");
  }

  return {
    fail: {
      actorId: invocation.id,
      error: new EffectFailure(failure.cause),
      type: "xstate.error.actor",
    },
    probe: { type: "UNHANDLED" },
    succeed: {
      actorId: invocation.id,
      output: success.stats,
      type: "xstate.done.actor",
    },
  };
};

const domainOutcome = (outcome: InspectOutcome | undefined) =>
  outcome?._tag === "Unreadable"
    ? {
        _tag: outcome._tag,
        error: Result.getOrThrow(Cause.findError(outcome.cause)),
      }
    : outcome;

const assertSnapshot = (
  snapshot: SnapshotFrom<typeof inspectMachine>,
  expected?: InspectOutcome
) => {
  expect(snapshot.status).toBe(expected === undefined ? "active" : "done");
  expect(snapshot.value).toBe(
    Match.value(expected?._tag).pipe(
      Match.when("Inspected", () => "inspected"),
      Match.when("Unreadable", () => "unreadable"),
      Match.orElse(() => "reading")
    )
  );
  expect(domainOutcome(snapshot.context.outcome)).toStrictEqual(
    domainOutcome(expected)
  );
  expect(domainOutcome(snapshot.output)).toStrictEqual(domainOutcome(expected));

  if (snapshot.output?._tag === "Unreadable") {
    expect(Schema.is(FileStatsError)(Cause.squash(snapshot.output.cause))).toBe(
      true
    );
  }
};

const terminalPathsFor = (scenario: InspectionScenario) => {
  const { succeed, fail } = eventsFor(scenario);

  const paths = getShortestPaths(inspectMachine, {
    events: [succeed, fail],
    input: { path: scenario.stats.path },
    limit: 8,
    stopWhen: (snapshot) => snapshot.status === "done",
    toState: (snapshot) => snapshot.status === "done",
  });

  expect(paths).toHaveLength(2);
  expect(paths.map(({ steps }) => steps.at(-1)?.event.type)).toEqual(
    expect.arrayContaining([succeed.type, fail.type])
  );

  return paths;
};

const outcomeForEvent = (
  type: string,
  { success, failure }: ReturnType<typeof outcomesFor>
) =>
  Match.value(type).pipe(
    Match.when("xstate.done.actor", () => success),
    Match.when("xstate.error.actor", () => failure),
    Match.option,
    Option.getOrUndefined
  );

const withProbeHistory = (
  scenario: InspectionScenario,
  probes: number,
  path: ReturnType<typeof terminalPathsFor>[number]
) => {
  const { probe } = eventsFor(scenario);

  return [
    ...Array.from({ length: probes }, () => probe),
    ...path.steps.slice(1).map(({ event }) => event),
  ];
};

const replayActor = Effect.fn("replayActor")(function* replayActor(
  scenario: InspectionScenario,
  history: ReturnType<typeof withProbeHistory>,
  lateCommands: readonly InspectionCommand[]
) {
  const outcomes = outcomesFor(scenario);
  const { failure, success } = outcomes;
  let expected: InspectOutcome | undefined;
  const result = yield* Deferred.make<typeof scenario.stats, FileStatsError>();
  const requested: string[] = [];

  const inspector = FileInspector.of({
    inspect: Effect.fn("FileInspector.inspect")((path) => {
      requested.push(path);

      return Deferred.await(result);
    }),
  });

  const actor = yield* createEffectActor(inspectMachine, {
    input: { path: scenario.stats.path },
  }).pipe(Effect.provideService(FileInspector, inspector));

  yield* waitFor(actor, (snapshot) => snapshot.status === "active");
  assertSnapshot(actor.getSnapshot());

  for (const event of history) {
    expected = outcomeForEvent(event.type, outcomes);

    if (expected === undefined) {
      const before = actor.getSnapshot();
      yield* sendAndAwait(actor, event);
      expect(actor.getSnapshot()).toBe(before);
    } else {
      yield* Match.value(expected).pipe(
        Match.tag("Unreadable", ({ cause }) =>
          Deferred.failCause(result, cause)
        ),
        Match.tag("Inspected", ({ stats }) => Deferred.succeed(result, stats)),
        Match.exhaustive
      );
      yield* waitFor(actor, ({ status }) => status !== "active");
    }

    assertSnapshot(actor.getSnapshot(), expected);
  }

  const terminal = actor.getSnapshot();
  const events = eventsFor(scenario);

  for (const command of [
    ...lateCommands,
    "probe",
    "succeed",
    "fail",
  ] satisfies InspectionCommand[]) {
    yield* send(actor, events[command]);
    expect(actor.getSnapshot()).toBe(terminal);
    assertSnapshot(actor.getSnapshot(), expected);
  }

  expect(requested).toStrictEqual([scenario.stats.path]);
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Machine-level failures are defects; FileStatsError travels through the final outcome.
  expect(domainOutcome(yield* join(actor).pipe(Effect.orDie))).toStrictEqual(
    domainOutcome(expected)
  );

  const running = runInspectMachine(scenario.stats.path).pipe(
    Effect.provideService(FileInspector, inspector)
  );

  if (expected?._tag === "Unreadable") {
    expect(yield* Effect.flip(running)).toStrictEqual(
      Cause.squash(failure.cause)
    );
  } else {
    expect(yield* running).toStrictEqual(success.stats);
  }
}, Effect.scoped);

describe("inspection lifecycle contract", () => {
  it.effect.prop(
    "preserves typed failures, defects and interruption through invoked errors",
    {
      kind: Schema.Literals(["failure", "defect", "interruption"]),
      reason: FileStatsFailure,
    },
    ({ kind, reason }) =>
      Effect.gen(function* preservesCause() {
        const error = new FileStatsError({ path: "generated.txt", reason });

        const cause = Match.value(kind).pipe(
          Match.when("failure", () => Cause.fail(error)),
          Match.when("defect", () => Cause.die(error)),
          Match.when("interruption", () => Cause.interrupt()),
          Match.exhaustive
        );

        const inspector = FileInspector.of({
          inspect: Effect.fn("FileInspector.inspect")(() =>
            Effect.failCause(cause)
          ),
        });

        const exit = yield* runInspectMachine(error.path).pipe(
          Effect.provideService(FileInspector, inspector),
          Effect.exit
        );

        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          expect(exit.cause.reasons.map((entry) => entry._tag)).toStrictEqual(
            cause.reasons.map((entry) => entry._tag)
          );

          if (kind === "failure") {
            expect(Result.getOrThrow(Cause.findError(exit.cause))).toBe(error);
          } else if (kind === "defect") {
            expect(Result.getOrThrow(Cause.findDefect(exit.cause))).toBe(error);
          }
        }
      }),
    { arbitrary: { runs: 100 } }
  );
  it.prop(
    "graph witnesses reach both terminal outcomes through bounded probe histories",
    { probes: probeCount, scenario: Scenario },
    ({ probes, scenario }) => {
      const outcomes = outcomesFor(scenario);

      for (const path of terminalPathsFor(scenario)) {
        const history = withProbeHistory(scenario, probes, path);

        const paths = getPathsFromEvents(inspectMachine, history, {
          input: { path: scenario.stats.path },
          limit: maxProbes + 1,
        });

        expect(paths).toHaveLength(1);

        for (const { steps } of paths) {
          expect(steps).toHaveLength(history.length + 1);

          for (const { state, event } of steps) {
            assertSnapshot(state, outcomeForEvent(event.type, outcomes));
          }
        }
      }
    },
    { arbitrary: { runs: 200 } }
  );

  it.effect.prop(
    "real actor replays both graph witnesses and ignores events after completion",
    { generated: commands, probes: probeCount, scenario: Scenario },
    ({ generated, probes, scenario }) =>
      Effect.gen(function* replayGraphWitnesses() {
        for (const path of terminalPathsFor(scenario)) {
          yield* replayActor(
            scenario,
            withProbeHistory(scenario, probes, path),
            generated
          );
        }
      }),
    { arbitrary: { runs: 200 } }
  );
});
