import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import {
  Effect,
  Layer,
  Logger,
  Match,
  Option,
  References,
  Result,
  Schema,
} from "effect";

import {
  launchApp,
  pressButton,
  restoreForeground,
  tapElement,
} from "./acts.js";
import {
  ActOptions,
  AlertKind,
  ClassifiedPersonLocation,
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
import { containsPeopleName } from "./people.js";
import {
  AuditOutcome,
  IphoneAudit,
  IphoneSessions,
  personLocation,
} from "./reads.js";
import type { IphoneAuditRecord } from "./reads.js";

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
  observedAtRange: Schema.optionalKey(
    Schema.Tuple([Schema.Finite, Schema.Finite])
  ),
  driverLocation: Schema.optionalKey(Schema.Literal("Unknown")),
  verification: Schema.optionalKey(
    Schema.Literals(["Verified", "PostMismatch"])
  ),
});

const CommandTrace = Schema.Array(
  Schema.Union([ForegroundCommand, DismissAlert])
);

const sameTrace = Schema.toEquivalence(CommandTrace);

const RowSelections = Schema.Array(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

const sameSelections = Schema.toEquivalence(RowSelections);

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
  selectedRows: Schema.optionalKey(RowSelections),
  excludedNames: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isNonEmpty()))
  ),
  excludedText: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isNonEmpty()))
  ),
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
  readonly selectedRows?: Effect.Effect<typeof RowSelections.Type, never, R>;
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

const isUnknownLocation = Schema.is(ClassifiedPersonLocation.cases.Unknown);

const normalize = (text: string) => text.normalize("NFC").toLowerCase();

type InspectEvidence = (serialized: string) => void;

const checkStep = Effect.fnUntraced(function* checkStep(
  [index, { step, expect }]: readonly [
    number,
    (typeof Vector.Type.steps)[number],
  ],
  verified: "Atomic" | "PostVerified",
  driver: IphoneDriverService,
  inspect: InspectEvidence
) {
  let unknownLocation = false;

  const observed = IphoneDriver.of({
    status: driver.status.bind(driver),
    screenshot: driver.screenshot.bind(driver),
    elements: driver.elements.bind(driver),
    currentApp: driver.currentApp.bind(driver),
    listApps: driver.listApps.bind(driver),
    tap: driver.tap.bind(driver),
    tapElement: driver.tapElement.bind(driver),
    longPress: driver.longPress.bind(driver),
    swipe: driver.swipe.bind(driver),
    typeText: driver.typeText.bind(driver),
    pressButton: driver.pressButton.bind(driver),
    launchApp: driver.launchApp.bind(driver),
    terminateApp: driver.terminateApp.bind(driver),
    openUrl: driver.openUrl.bind(driver),
    unlock: driver.unlock.bind(driver),
    batch: driver.batch.bind(driver),
    inspectAct: driver.inspectAct.bind(driver),
    commitAct: Effect.fnUntraced(function* observeReceipt(input) {
      const receipt = yield* driver.commitAct(input);
      inspect(JSON.stringify(receipt));

      return receipt;
    }),
    personLocation: Effect.fnUntraced(function* observeLocation(input) {
      const result = yield* Effect.result(driver.personLocation(input));
      inspect(JSON.stringify(result));

      if (Result.isFailure(result)) {
        inspect(String(result.failure));
      } else {
        unknownLocation = isUnknownLocation(result.success);
      }

      return yield* Effect.fromResult(result);
    }),
  });

  const result = yield* Effect.result(runStep(step)).pipe(
    Effect.provideService(IphoneDriver, observed)
  );

  inspect(JSON.stringify(result));

  if (expect.driverLocation === "Unknown" && !unknownLocation) {
    return [`step ${index} driver location`];
  }

  if (Result.isFailure(result)) {
    const error = result.failure;
    inspect(String(error));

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
        (expect.observedAtRange === undefined
          ? sameLocation(value, expect.location)
          : value.observedAt >= expect.observedAtRange[0] &&
            value.observedAt <= expect.observedAtRange[1] &&
            sameLocation(
              { ...value, observedAt: expect.location.observedAt },
              expect.location
            ));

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

        const { driver, attempts, commands, selectedRows } =
          yield* open(vector);

        const excluded = (vector.excludedText ?? []).map(normalize);

        const containsExcludedName = containsPeopleName(
          vector.excludedNames ?? []
        );

        const checkPrivacy =
          excluded.length > 0 || (vector.excludedNames?.length ?? 0) > 0;

        let leaked = false;

        const inspect: InspectEvidence = (serialized) => {
          const text = normalize(serialized);
          leaked ||=
            containsExcludedName(serialized) ||
            excluded.some((marker) => text.includes(marker));
        };

        const logger = Logger.make((entry) => {
          inspect(Logger.formatJson.log(entry));
        });

        const fixtures = Layer.mergeAll(
          checkPrivacy ? Logger.layer([logger]) : Layer.empty,
          Layer.succeed(IphoneAudit, {
            record: Effect.fn("Conformance.audit")(
              (record: typeof IphoneAuditRecord.Type) =>
                Effect.sync(() => {
                  inspect(JSON.stringify(record));
                })
            ),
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
          checkStep(step, verified, driver, inspect)
        ).pipe(
          Effect.provide(fixtures),
          Effect.provideService(References.MinimumLogLevel, "All"),
          Effect.provideService(CurrentCaller, "synthetic-conformance-session")
        );

        const actualAttempts = yield* attempts;
        const actualCommands = yield* commands;

        const foreground = yield* Effect.option(
          driver.currentApp({ wake: false })
        );

        const failures = steps.flat();

        if (vector.selectedRows !== undefined) {
          const rows = selectedRows === undefined ? null : yield* selectedRows;

          if (rows === null || !sameSelections(rows, vector.selectedRows)) {
            failures.push("selected rows");
          }
        }

        inspect(JSON.stringify([actualAttempts, actualCommands]));

        if (leaked) {
          failures.push("excluded text");
        }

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
