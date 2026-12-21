import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import { Effect, Layer, Match, Option, Result, Schema } from "effect";

import {
  launchApp,
  pressButton,
  restoreForeground,
  tapElement,
} from "./acts.js";
import {
  ActOptions,
  AlertKind,
  DismissAlert,
  ForegroundCommand,
  HomeInput,
  IphoneDriver,
  LaunchAppInput,
  PersonId,
  PersonLocation,
  PersonLocationInput,
  TapElementInput,
} from "./driver.js";
import type { IphoneDriverService } from "./driver.js";
import {
  AuditOutcome,
  IphoneAudit,
  IphoneSessions,
  personLocation,
} from "./reads.js";

const Step = Schema.Union([
  Schema.TaggedStruct("launchApp", { input: LaunchAppInput }),
  Schema.TaggedStruct("tapElement", { input: TapElementInput }),
  Schema.TaggedStruct("pressButton", { input: HomeInput }),
  Schema.TaggedStruct("restoreForeground", { input: ActOptions }),
  Schema.TaggedStruct("personLocation", { input: PersonLocationInput }),
]);

const Expectation = Schema.Struct({
  outcome: AuditOutcome,
  alert: Schema.optionalKey(AlertKind),
  location: Schema.optionalKey(PersonLocation),
  verification: Schema.optionalKey(
    Schema.Literals(["Verified", "PostMismatch"])
  ),
});

const CommandTrace = Schema.Array(
  Schema.Union([ForegroundCommand, DismissAlert])
);

const sameTrace = Schema.toEquivalence(CommandTrace);

const Vector = Schema.Struct({
  id: Schema.String,
  fixture: Schema.String,
  servedPerson: PersonId,
  steps: Schema.NonEmptyArray(
    Schema.Struct({ step: Step, expect: Expectation })
  ),
  attempts: CommandTrace,
  commands: CommandTrace,
  foreground: Schema.String,
});

export type IphoneActionVector = typeof Vector.Type;

export const IphoneActionVectors = Schema.Struct({
  version: Schema.Literal(2),
  cases: Schema.NonEmptyArray(Vector),
});

export interface IphoneActionVectorHost {
  readonly verification: "atomic" | "post";
}

export interface IphoneActionVectorFixture<R = never> {
  readonly driver: IphoneDriverService;
  readonly attempts: Effect.Effect<typeof CommandTrace.Type, never, R>;
  readonly commands: Effect.Effect<typeof CommandTrace.Type, never, R>;
}

const runStep = Match.type<typeof Step.Type>().pipe(
  Match.tagsExhaustive({
    launchApp: ({ input }) => launchApp(input),
    tapElement: ({ input }) => tapElement(input),
    pressButton: ({ input }) => pressButton(input),
    restoreForeground: ({ input }) => restoreForeground(input),
    personLocation: ({ input }) => personLocation(input),
  })
);

const sameLocation = Schema.toEquivalence(PersonLocation);

const checkStep = Effect.fnUntraced(function* checkStep(
  [index, { step, expect }]: readonly [
    number,
    (typeof Vector.Type.steps)[number],
  ],
  verified: "Atomic" | "PostVerified"
) {
  const result = yield* Effect.result(runStep(step));

  if (Result.isFailure(result)) {
    const error = result.failure;

    const alert = Match.value(error).pipe(
      Match.tag("SystemAlert", ({ kind }) => kind),
      Match.orElse(() => null)
    );

    return error._tag === expect.outcome &&
      alert === (expect.alert ?? null) &&
      expect.location === undefined &&
      expect.verification === undefined
      ? []
      : [`step ${index} failure`];
  }

  if (expect.outcome !== "ok" || expect.alert !== undefined) {
    return [`step ${index} outcome`];
  }

  const value = result.success;

  const verification =
    expect.verification === "Verified" ? verified : expect.verification;

  const matches =
    "accepted" in value
      ? expect.location === undefined && value.verification === verification
      : expect.verification === undefined &&
        expect.location !== undefined &&
        sameLocation(value, expect.location);

  return matches ? [] : [`step ${index} output`];
});

export const runIphoneActionVectors = Effect.fn("Iphone.conformance.actions")(
  function* runIphoneActionVectors<E, R, R2>(
    vectors: typeof IphoneActionVectors.Type,
    host: IphoneActionVectorHost,
    open: (
      vector: IphoneActionVector
    ) => Effect.Effect<IphoneActionVectorFixture<R2>, E, R>
  ) {
    const ids = new Set<string>();
    const verified = host.verification === "atomic" ? "Atomic" : "PostVerified";

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* checkVector(vector) {
        const duplicate = ids.has(vector.id);
        ids.add(vector.id);
        const { driver, attempts, commands } = yield* open(vector);

        const fixtures = Layer.mergeAll(
          Layer.succeed(IphoneDriver, driver),
          Layer.succeed(IphoneAudit, {
            record: Effect.fn("Conformance.audit")(() => Effect.void),
          }),
          Layer.succeed(IphoneSessions, {
            find: Effect.fn("Conformance.session")(() =>
              Effect.succeedSome({
                principalClass: "shitrat-session",
                person: vector.servedPerson,
              })
            ),
          })
        );

        const steps = yield* Effect.forEach(vector.steps.entries(), (step) =>
          checkStep(step, verified)
        ).pipe(
          Effect.provide(fixtures),
          Effect.provideService(CurrentCaller, "synthetic-conformance-session")
        );

        const actualAttempts = yield* attempts;
        const actualCommands = yield* commands;

        const foreground = yield* Effect.option(
          driver.currentApp({ wake: false })
        );

        const failures = steps.flat();

        if (duplicate) {
          failures.push("duplicate id");
        }

        if (!sameTrace(actualAttempts, vector.attempts)) {
          failures.push("attempts");
        }

        if (!sameTrace(actualCommands, vector.commands)) {
          failures.push("commands");
        }

        if (
          Option.isNone(foreground) ||
          foreground.value.app.bundleId !== vector.foreground
        ) {
          failures.push("foreground");
        }

        return { id: vector.id, failures };
      }),
      { concurrency: 1 }
    ).pipe(Effect.withTracerEnabled(false));
  }
);
