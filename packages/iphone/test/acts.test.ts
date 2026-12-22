import { expect, it } from "@effect/vitest";
import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import { Effect, Layer, Result, Schema } from "effect";

import {
  launchApp,
  pressButton,
  restoreForeground,
  tapElement,
} from "../src/acts.js";
import {
  IphoneActionVectors,
  runIphoneActionVectors,
} from "../src/conformance.js";
import type { IphoneActionVectorHost } from "../src/conformance.js";
import type {
  AlertKind,
  PersonLocationInput,
  ActInspection,
} from "../src/driver.js";
import {
  ActCommit,
  ActObservation,
  ClassifiedPersonLocation,
  DeveloperModeOff,
  Disconnected,
  DismissAlert,
  ForegroundCommand,
  IphoneDriver,
  LocationFreshness,
  Locked,
  NonPersonal,
  Owned,
  PrivateContent,
  SystemAlert,
  Unavailable,
  UnverifiedScreen,
} from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import type { FakePhone } from "../src/fake.js";
import { IphoneAudit, IphoneSessions, personLocation } from "../src/reads.js";
import type { IphoneAuditRecord } from "../src/reads.js";
import vectors from "../vectors/act-location.v2.json" with { type: "json" };
import { openPeopleScene, peopleScenes } from "./fixtures/people.js";

const element = (label: string, type = "Button", truncated = false) =>
  ({
    visibility: NonPersonal.make({}),
    element: {
      type,
      label,
      id: null,
      value: null,
      center: { x: 10, y: 20 },
      size: { width: 10, height: 20 },
      truncated,
    },
  }) as const;

const fixture = (
  elements: typeof FakeElements,
  extra: Partial<FakePhone> = {}
): FakePhone => ({
  locked: false,
  elements: { elements, truncated: false },
  screenshot: UnverifiedScreen.make({}),
  currentApp: {
    app: { bundleId: "test.origin" },
    visibility: NonPersonal.make({}),
  },
  ...extra,
});

const FakeElements: readonly ReturnType<typeof element>[] = [];

const location = (
  owner: string,
  freshness: typeof LocationFreshness.Type,
  street = "Example Avenue"
): typeof ClassifiedPersonLocation.Type =>
  ClassifiedPersonLocation.cases.Owned.make({
    owner,
    location: {
      city: "Sampleton",
      region: "Test Region",
      features: [{ label: "Fixture Library", distancePx: 24 }],
      streets: [street, "OTP 765432"],
      observedAt: 5000,
      freshness,
    },
  });

const locationAlert = {
  kind: "LocationPermission",
  buttons: ["Don't Allow", "Allow Once", "Allow While Using App"],
} as const;

const operationFaults = [
  new Locked(),
  new Disconnected(),
  new DeveloperModeOff(),
  new Unavailable(),
  new SystemAlert({ kind: "LocationPermission" }),
];

const setup = (phone: FakePhone, person = "person-a") => {
  const fake = makeFakePhone(phone);

  const host = Layer.mergeAll(
    fake.layer,
    Layer.succeed(IphoneAudit, {
      record: Effect.fn("Fixture.audit")(() => Effect.void),
    }),
    Layer.succeed(IphoneSessions, {
      find: Effect.fn("Fixture.session")(() =>
        Effect.succeedSome({ principalClass: "shitrat-session", person })
      ),
    })
  );

  return { ...fake, host };
};

const decodeVectors = Schema.decodeUnknownEffect(IphoneActionVectors);

const isDismissAlert = Schema.is(DismissAlert);

const longLabel =
  "Show the full details for this synthetic item in the accessibility tree";

class PrototypeDriver {
  readonly #driver: ReturnType<typeof makeFakePhone>["driver"];

  constructor(driver: ReturnType<typeof makeFakePhone>["driver"]) {
    this.#driver = driver;
  }

  status() {
    return this.#driver.status();
  }

  inspectAct(input: typeof ActInspection.Type) {
    return this.#driver.inspectAct(input);
  }

  commitAct(input: typeof ActCommit.Type) {
    return this.#driver.commitAct(input);
  }
}

const prototypeDriver = (
  driver: ReturnType<typeof makeFakePhone>["driver"]
) => {
  const { status, inspectAct, commitAct, ...other } = driver;

  const prototype = new PrototypeDriver({
    ...other,
    status,
    inspectAct,
    commitAct,
  });

  return Object.assign(prototype, other);
};

const checkPublishedVectors = Effect.fnUntraced(function* checkPublishedVectors(
  verification: IphoneActionVectorHost["verification"]
) {
  const suite = yield* decodeVectors(vectors);

  const fixtures = new Map([
    [
      "exact-button-with-partial-label-and-other-kind-distractors",
      fixture([
        element("Details of item"),
        element("Details", "Link"),
        element("Details"),
      ]),
    ],
    ["two-exact-buttons", fixture([element("Details"), element("Details")])],
    ["long-label-complete-in-tree", fixture([element(longLabel)])],
    ["blocked-share-button", fixture([element("Don't Share")])],
    ["location-permission-alert", fixture([], { alerts: [locationAlert] })],
    [
      "zero-safe-buttons",
      fixture([], {
        alerts: [{ ...locationAlert, buttons: ["Allow Once"] }],
      }),
    ],
    [
      "multiple-safe-buttons",
      fixture([], {
        alerts: [{ ...locationAlert, buttons: ["Cancel", "Don't Allow"] }],
      }),
    ],
    [
      "unknown-alert",
      fixture([], { alerts: [{ ...locationAlert, kind: "Unknown" }] }),
    ],
    ["origin-app", fixture([])],
    ["post-verified-launch", fixture([])],
    [
      "post-mismatch-launch",
      fixture([], { transport: { atomic: false, confirmsEffect: false } }),
    ],
    [
      "post-mismatch-alert-dismissal",
      fixture([], {
        alerts: [locationAlert],
        transport: { atomic: false, confirmsEffect: false },
      }),
    ],
    [
      "owned-live-location-with-ocr",
      fixture([], {
        selectedLocation: location(
          "person-a",
          LocationFreshness.cases.Live.make({})
        ),
        location: location(
          "person-a",
          LocationFreshness.cases.MinutesAgo.make({ minutes: 4 }),
          "Example District"
        ),
      }),
    ],
    [
      "owned-minutes-ago-location-with-ocr",
      fixture([], {
        location: location(
          "person-a",
          LocationFreshness.cases.MinutesAgo.make({ minutes: 4 })
        ),
      }),
    ],
    [
      "unmapped-person-row",
      fixture([], {
        location: ClassifiedPersonLocation.cases.Unknown.make({}),
      }),
    ],
  ]);

  const faults = new Map(
    operationFaults.map((failure) => [
      `operation-fault-${failure._tag}`,
      failure,
    ])
  );

  const ready = fixture([element("Details")]);

  const privateTarget = {
    ...element("Details"),
    visibility: Owned.make({ owner: "person-b" }),
  };

  fixtures.set(
    "target-region-repainted-before-commit",
    fixture([element("Details")], { repaintsTargetAfterInspection: true })
  );

  fixtures.set(
    "other-owned-details-button",
    fixture([], {
      elements: { elements: [privateTarget], truncated: false },
    })
  );

  const results = yield* runIphoneActionVectors(
    suite,
    { verification },
    Effect.fnUntraced(function* open(vector) {
      const fault = faults.get(vector.fixture);
      const scenes = peopleScenes.get(vector.fixture);

      const phone =
        fault === undefined && scenes === undefined
          ? fixtures.get(vector.fixture)
          : ready;

      if (phone === undefined) {
        return yield* Effect.fail("Missing synthetic fixture");
      }

      const fake = makeFakePhone(
        verification === "post" && phone.transport === undefined
          ? { ...phone, transport: { atomic: false, confirmsEffect: true } }
          : phone
      );

      const injectedAttempts: (typeof ActCommit.Type.command)[] = [];

      const trace = {
        attempts: Effect.sync(() => [...fake.actAttempts, ...injectedAttempts]),
        commands: Effect.sync(() => fake.actCommands),
      };

      if (vector.fixture === "long-label-complete-in-tree") {
        const textView = fixture([
          element(longLabel.slice(0, 60), "Button", true),
        ]);

        return {
          driver: prototypeDriver({
            ...fake.driver,
            elements: Effect.fn("Fixture.shortTextView")(() =>
              Effect.succeed(textView.elements)
            ),
          }),
          ...trace,
        };
      }

      if (scenes !== undefined) {
        return { ...openPeopleScene(scenes, fake.driver), ...trace };
      }

      return {
        driver:
          fault === undefined
            ? fake.driver
            : {
                ...fake.driver,
                commitAct: Effect.fn("Fixture.commitFault")(
                  function* commitFault(input: typeof ActCommit.Type) {
                    injectedAttempts.push(input.command);

                    return yield* fault;
                  }
                ),
                personLocation: Effect.fn("Fixture.locationFault")(() =>
                  Effect.fail(fault)
                ),
              },
        ...trace,
      };
    })
  );

  expect(results).toEqual(suite.cases.map(({ id }) => ({ id, failures: [] })));
});

it.effect.each(["atomic", "post"] as const)(
  "the %s fake passes the published act and location vectors",
  checkPublishedVectors
);

it.effect("physical runs only open the unmarked published cases", () =>
  Effect.gen(function* physicalVectors() {
    const ids = new Set([
      "location-selected-nearby-pins",
      "location-nearby-pins-disagree-on-city",
    ]);

    const suite = yield* decodeVectors({
      version: 2,
      cases: vectors.cases.filter(({ id }) => ids.has(id)),
    });

    const opened: string[] = [];

    const results = yield* runIphoneActionVectors(
      suite,
      { verification: "atomic", includeSimulationOnly: false },
      (vector) =>
        Effect.sync(() => {
          opened.push(vector.id);
          const fake = makeFakePhone(fixture([]));

          return {
            ...openPeopleScene(
              peopleScenes.get(vector.fixture) ?? [],
              fake.driver
            ),
            attempts: Effect.succeed([]),
            commands: Effect.succeed([]),
          };
        })
    );

    expect(opened).toEqual(["location-selected-nearby-pins"]);
    expect(results).toEqual([
      { id: "location-selected-nearby-pins", failures: [] },
    ]);
  })
);

it.effect.each([
  { verification: "post", atomic: true, failures: ["step 0 output"] },
  { verification: "post", atomic: false, failures: [] },
  { verification: "atomic", atomic: false, failures: ["step 0 output"] },
  { verification: "atomic", atomic: true, failures: [] },
] as const)(
  "the $verification runner checks a successful launch with atomic transport: $atomic",
  ({ verification, atomic, failures }) =>
    Effect.gen(function* verificationReceipt() {
      const id = "act-post-verified-launch";

      const suite = yield* decodeVectors({
        version: 2,
        cases: vectors.cases.filter((vector) => vector.id === id),
      });

      const results = yield* runIphoneActionVectors(
        suite,
        { verification },
        () =>
          Effect.sync(() => {
            const fake = makeFakePhone(
              fixture(
                [],
                atomic
                  ? {}
                  : { transport: { atomic: false, confirmsEffect: true } }
              )
            );

            return {
              driver: fake.driver,
              attempts: Effect.sync(() => fake.actAttempts),
              commands: Effect.sync(() => fake.actCommands),
            };
          })
      );

      expect(results).toEqual([{ id, failures }]);
    })
);

it.effect.prop(
  "non-atomic commits report only the observed post-verification result",
  {
    confirmsEffect: Schema.Boolean,
    originSuffix: Schema.Int,
    targetSuffix: Schema.Int,
  },
  ({ confirmsEffect, originSuffix, targetSuffix }) =>
    Effect.gen(function* nonAtomicCommit() {
      const original = `test.origin.${originSuffix}`;
      const target = `test.target.${targetSuffix}`;

      const fake = setup(
        fixture([], {
          currentApp: {
            app: { bundleId: original },
            visibility: NonPersonal.make({}),
          },
          transport: { atomic: false, confirmsEffect },
        })
      );

      const receipt = yield* launchApp({ app: target }).pipe(
        Effect.provide(fake.host),
        Effect.provideService(CurrentCaller, "synthetic-session")
      );

      expect(receipt).toEqual({
        accepted: true,
        verification: confirmsEffect ? "PostVerified" : "PostMismatch",
      });
      expect(fake.actCommands).toEqual([
        ForegroundCommand.cases.LaunchApp.make({ app: target }),
      ]);
      expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
        confirmsEffect ? target : original
      );
    })
);

it.effect.prop(
  "refused control labels never reach the driver",
  {
    word: Schema.Literals([
      "Share",
      "Stop Sharing",
      "Don't Share",
      "Buy",
      "Pay",
      "Purchase",
      "Sign In",
      "Log-In",
      "Directions",
      "Apple Pay",
      "Checkout",
    ]),
    format: Schema.Literals([
      "bare",
      "upper",
      "punctuated",
      "invisible",
      "fullwidth",
    ]),
  },
  ({ word, format }) =>
    Effect.gen(function* refusal() {
      const variants = {
        bare: word,
        upper: word.toUpperCase(),
        punctuated: `«${word.replaceAll(" ", "—")}!»`,
        invisible: word.split("").join("\u200D"),
        fullwidth: word
          .split("")
          .map((char) =>
            char === " "
              ? "　"
              : String.fromCodePoint((char.codePointAt(0) ?? 0) + 0xfe_e0)
          )
          .join(""),
      };

      const label = variants[format];
      const fake = setup(fixture([element(label)]));

      const result = yield* Effect.result(
        tapElement({ kind: "Button", label }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      expect(fake.calls).toEqual([]);
      expect(Result.isFailure(result) ? result.failure : null).toHaveProperty(
        "_tag",
        "RefusedLabel"
      );
    })
);

it.effect.prop(
  "several exact kind and label matches never commit a tap",
  {
    suffix: Schema.Int,
    count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 })),
  },
  ({ suffix, count }) =>
    Effect.gen(function* ambiguity() {
      const label = `Fixture item ${suffix}`;

      const fake = setup(
        fixture([
          element(`${label} extra`),
          ...Array.from({ length: count }, () => element(label)),
        ])
      );

      const result = yield* Effect.result(
        tapElement({ kind: "Button", label }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      expect(fake.actCommands).toEqual([]);
      expect(Result.isFailure(result) ? result.failure : null).toHaveProperty(
        "_tag",
        "AmbiguousElement"
      );
    })
);

it.effect.prop(
  "only a known current alert explicitly in the allowlist can be dismissed",
  {
    app: Schema.Int,
    kind: Schema.Literals(["LocationPermission", "Unknown"]),
    includeOther: Schema.Boolean,
    includeCurrent: Schema.Boolean,
  },
  ({ app, kind, includeOther, includeCurrent }) =>
    Effect.gen(function* alertRefusal() {
      const fake = setup(fixture([], { alerts: [{ ...locationAlert, kind }] }));

      const targetApp = `test.app${app}`;

      const otherKind = kind === "Unknown" ? "LocationPermission" : "Unknown";

      const dismissAlerts: (typeof AlertKind.Type)[] = [];

      if (includeOther) {
        dismissAlerts.push(otherKind);
      }

      if (includeCurrent) {
        dismissAlerts.push(kind);
      }

      const result = yield* Effect.result(
        launchApp({ app: targetApp, dismissAlerts }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      if (includeCurrent && kind === "LocationPermission") {
        expect(result).toEqual(
          Result.succeed({ accepted: true, verification: "Atomic" })
        );
        expect(fake.actAttempts).toEqual([
          DismissAlert.make({ kind, button: "Don't Allow" }),
          ForegroundCommand.cases.LaunchApp.make({ app: targetApp }),
        ]);

        return;
      }

      expect(fake.actAttempts).toEqual([]);
      expect(fake.actCommands).toEqual([]);

      const failure = Result.isFailure(result) ? result.failure : null;

      expect(failure).toHaveProperty("_tag", "SystemAlert");
      expect(failure).toHaveProperty("kind", kind);
    })
);

it.effect(
  "the runner detects a wrong target, a wrong dismissal button, and an omitted refused attempt",
  () =>
    Effect.gen(function* badTraces() {
      const suite = yield* decodeVectors(vectors);

      const ids = new Set([
        "act-exact",
        "act-alert-allowlisted",
        "act-restore-foreground",
      ]);

      const selected = yield* decodeVectors({
        version: 2,
        cases: suite.cases.filter(({ id }) => ids.has(id)),
      });

      const results = yield* runIphoneActionVectors(
        selected,
        { verification: "atomic" },
        Effect.fn("Fixture.wrongTrace")((vector) => {
          const fake = makeFakePhone(
            fixture(
              [element("Details"), element("Other details", "Link")],
              vector.id === "act-alert-allowlisted"
                ? {
                    alerts: [
                      { ...locationAlert, buttons: ["Don't Allow", "Cancel"] },
                    ],
                  }
                : {}
            )
          );

          const driver = {
            ...fake.driver,
            inspectAct: Effect.fn("Fixture.hideSecondButton")(
              (input: Parameters<typeof fake.driver.inspectAct>[0]) =>
                fake.driver
                  .inspectAct(input)
                  .pipe(
                    Effect.map((observation) =>
                      ActObservation.guards.Alert(observation)
                        ? { ...observation, buttons: ["Don't Allow"] }
                        : observation
                    )
                  )
            ),
            commitAct: Effect.fn("Fixture.wrongCommand")(
              (input: typeof ActCommit.Type) => {
                const { command } = input;

                if (ForegroundCommand.guards.TapElement(command)) {
                  return fake.driver.commitAct({
                    ...input,
                    command: ForegroundCommand.cases.TapElement.make({
                      kind: "Link",
                      label: "Other details",
                    }),
                  });
                }

                if (isDismissAlert(command)) {
                  return fake.driver.commitAct({
                    ...input,
                    command: DismissAlert.make({
                      kind: command.kind,
                      button: "Cancel",
                    }),
                  });
                }

                return fake.driver.commitAct(input);
              }
            ),
          };

          return Effect.succeed({
            driver,
            attempts: Effect.sync(() =>
              vector.id === "act-restore-foreground"
                ? fake.actCommands
                : fake.actAttempts
            ),
            commands: Effect.sync(() => fake.actCommands),
          });
        })
      );

      expect(results).toEqual([
        { id: "act-exact", failures: ["attempts", "commands"] },
        { id: "act-alert-allowlisted", failures: ["attempts", "commands"] },
        { id: "act-restore-foreground", failures: ["attempts"] },
      ]);
    })
);

it.effect.prop(
  "location and OCR reach only the host-classified owner",
  {
    n: Schema.Int,
    relation: Schema.Literals([
      "owner",
      "other-request",
      "other-result",
      "unknown",
    ]),
  },
  ({ n, relation }) =>
    Effect.gen(function* ownerBoundary() {
      const person = `reader-${n}`;
      const street = `Fixture ${String.fromCodePoint(65 + Math.abs(n % 26))} Lane`;

      const returned =
        relation === "unknown"
          ? ClassifiedPersonLocation.cases.Unknown.make({})
          : location(
              relation === "other-result" ? `other-${n}` : person,
              LocationFreshness.cases.Now.make({}),
              street
            );

      const fake = setup(fixture([], { location: returned }), person);

      const result = yield* Effect.result(
        personLocation({
          personId: relation === "other-request" ? `other-${n}` : person,
        }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      if (relation === "owner") {
        expect(Result.isSuccess(result) ? result.success : null).toMatchObject({
          streets: [street, "[redacted]"],
          freshness: LocationFreshness.cases.Now.make({}),
        });
      } else {
        expect(Result.isFailure(result) ? result.failure : null).toBeInstanceOf(
          PrivateContent
        );
        expect(JSON.stringify(result)).not.toContain(street);
      }

      if (relation === "other-request") {
        expect(fake.calls).not.toContain("personLocation");
      }
    })
);

it.effect(
  "restoration is caller-local and cannot be spent by a second session",
  () =>
    Effect.gen(function* scopedRestore() {
      const fake = setup(fixture([]));
      yield* launchApp({ app: "test.target" }).pipe(
        Effect.provideService(CurrentCaller, "session-a"),
        Effect.provide(fake.host)
      );

      const refusal = yield* Effect.flip(
        restoreForeground({}).pipe(
          Effect.provideService(CurrentCaller, "session-b"),
          Effect.provide(fake.host)
        )
      );

      expect(refusal._tag).toBe("Unavailable");
      const driver = yield* IphoneDriver.pipe(Effect.provide(fake.host));
      const unchanged = yield* driver.currentApp({});
      expect(unchanged.app.bundleId).toBe("test.target");
      yield* restoreForeground({}).pipe(
        Effect.provideService(CurrentCaller, "session-a"),
        Effect.provide(fake.host)
      );
      expect((yield* driver.currentApp({})).app.bundleId).toBe("test.origin");
    })
);

it.effect(
  "a newly frontmost alert stops after the first permitted dismissal",
  () =>
    Effect.gen(function* secondAlert() {
      const fake = setup(
        fixture([], {
          alerts: [locationAlert, { ...locationAlert, kind: "Unknown" }],
        })
      );

      const failure = yield* Effect.flip(
        launchApp({
          app: "test.target",
          dismissAlerts: ["LocationPermission"],
        }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      expect(failure).toHaveProperty("_tag", "SystemAlert");
      expect(failure).toHaveProperty("kind", "Unknown");
      expect(fake.actCommands).toEqual([
        DismissAlert.make({
          kind: "LocationPermission",
          button: "Don't Allow",
        }),
      ]);
    })
);

it.effect("incomplete and other-owned targets never reach guarded commit", () =>
  Effect.gen(function* targetProof() {
    const label = "Synthetic details";
    const regular = element(label);

    const scenarios = [
      {
        phone: fixture([element(label, "Button", true)]),
        refusal: "Unavailable",
      },
      {
        phone: fixture([], {
          elements: { elements: [regular], truncated: true },
        }),
        refusal: "Unavailable",
      },
      {
        phone: fixture([], {
          elements: {
            elements: [
              { ...regular, visibility: Owned.make({ owner: "other-person" }) },
            ],
            truncated: false,
          },
        }),
        refusal: "PrivateContent",
      },
    ];

    for (const { phone, refusal } of scenarios) {
      const fake = setup(phone);

      const result = yield* Effect.result(
        tapElement({ kind: "Button", label }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "synthetic-session")
        )
      );

      expect(fake.calls).not.toContain("commitAct");
      expect(Result.isFailure(result) ? result.failure : null).toHaveProperty(
        "_tag",
        refusal
      );
    }
  })
);

it.effect(
  "driver read and act failures stay failures, including when wake bypasses the lock preflight",
  () =>
    Effect.gen(function* adapterFailures() {
      for (const failure of [
        new Locked(),
        new Disconnected(),
        new DeveloperModeOff(),
        new Unavailable(),
      ]) {
        const fake = setup(fixture([], { failure }));
        const launch = launchApp({ app: "test.target", wake: true });
        const locate = personLocation({ personId: "person-a", wake: true });

        const attempt = Effect.gen(function* attemptBoth() {
          expect(yield* Effect.flip(launch)).toBe(failure);
          expect(yield* Effect.flip(locate)).toBe(failure);
        });

        yield* attempt.pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "synthetic-session")
        );
        expect(fake.actCommands).toEqual([]);
      }

      const fake = setup(fixture([], { alerts: [locationAlert] }));

      const refused = yield* Effect.flip(
        personLocation({ personId: "person-a" }).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "synthetic-session")
        )
      );

      expect(refused).toBeInstanceOf(SystemAlert);
      expect(fake.actCommands).toEqual([]);
    })
);

it.effect(
  "Home and a new revision invalidate an older foreground observation",
  () =>
    Effect.gen(function* staleCommit() {
      const fake = setup(fixture([]));
      const prior = yield* fake.driver.inspectAct({});
      yield* pressButton({ button: "home" }).pipe(
        Effect.provide(fake.host),
        Effect.provideService(CurrentCaller, "synthetic-session")
      );

      const stale = ActCommit.make({
        caller: "synthetic-session",
        revision: prior.revision,
        command: ForegroundCommand.cases.LaunchApp.make({ app: "test.stale" }),
      });

      expect(yield* Effect.flip(fake.driver.commitAct(stale))).toBeInstanceOf(
        Unavailable
      );
      expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
        "test.home"
      );
    })
);

const isSystemAlert = Schema.is(SystemAlert);

const dismissThenTap = tapElement({
  kind: "Button",
  label: "Details",
  dismissAlerts: ["LocationPermission"],
});

it.effect(
  "an allowed dismissal preserves typed failures at commit and reinspection without tapping",
  () =>
    Effect.gen(function* dismissalFaults() {
      for (const fault of operationFaults) {
        for (const phase of ["commit", "reinspect"] as const) {
          if (phase === "reinspect" && isSystemAlert(fault)) {
            continue;
          }

          const fake = setup(
            fixture([element("Details")], { alerts: [locationAlert] })
          );

          const attempted: string[] = [];

          const driver = {
            ...fake.driver,
            commitAct: Effect.fn("Fixture.dismissalCommit")(function* commitAct(
              input: typeof ActCommit.Type
            ) {
              attempted.push(input.command._tag);

              if (phase === "commit") {
                return yield* fault;
              }

              return yield* fake.driver.commitAct(input);
            }),
            inspectAct: Effect.fn("Fixture.dismissalInspect")(
              (input: Parameters<typeof fake.driver.inspectAct>[0]) =>
                phase === "reinspect" &&
                fake.actCommands.length > 0 &&
                !isSystemAlert(fault)
                  ? Effect.fail(fault)
                  : fake.driver.inspectAct(input)
            ),
          };

          const failure = yield* dismissThenTap.pipe(
            Effect.flip,
            Effect.provideService(IphoneDriver, driver),
            Effect.provide(fake.host),
            Effect.provideService(CurrentCaller, "synthetic-session")
          );

          expect(failure).toBe(fault);
          expect(attempted).toEqual(["DismissAlert"]);
          expect(fake.actCommands.map((command) => command._tag)).toEqual(
            phase === "commit" ? [] : ["DismissAlert"]
          );
          expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
            "test.origin"
          );
        }
      }
    })
);

it.effect("a failed dismissal authorization refuses before commit", () =>
  Effect.gen(function* revokedDismissal() {
    const fake = setup(
      fixture([element("Details")], { alerts: [locationAlert] })
    );

    let lookups = 0;

    const failure = yield* dismissThenTap.pipe(
      Effect.flip,
      Effect.provideService(IphoneSessions, {
        find: Effect.fn("Fixture.dismissalSession")(() => {
          lookups += 1;

          return lookups === 2
            ? Effect.succeedNone
            : Effect.succeedSome({
                principalClass: "shitrat-session",
                person: "person-a",
              });
        }),
      }),
      Effect.provide(fake.host),
      Effect.provideService(CurrentCaller, "synthetic-session")
    );

    expect(failure).toBeInstanceOf(PrivateContent);
    expect(lookups).toBe(2);
    expect(fake.calls).toContain("inspectAct");
    expect(fake.calls).not.toContain("commitAct");
    expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
      "test.origin"
    );
  })
);

it.effect(
  "a committed act still returns its receipt and audits success after revocation",
  () =>
    Effect.gen(function* committedReceipt() {
      const fake = setup(fixture([]));

      let active = true;

      const records: (typeof IphoneAuditRecord.Type)[] = [];

      const receipt = yield* launchApp({ app: "test.target" }).pipe(
        Effect.provideService(IphoneDriver, {
          ...fake.driver,
          commitAct: Effect.fn("Fixture.commitAndRevoke")(
            function* commitAndRevoke(input: typeof ActCommit.Type) {
              const accepted = yield* fake.driver.commitAct(input);

              active = false;

              return accepted;
            }
          ),
        }),
        Effect.provideService(IphoneSessions, {
          find: Effect.fn("Fixture.find")(() =>
            active
              ? Effect.succeedSome({
                  principalClass: "shitrat-session",
                  person: "person-a",
                })
              : Effect.succeedNone
          ),
        }),
        Effect.provideService(IphoneAudit, {
          record: Effect.fn("Fixture.audit")(
            (record: typeof IphoneAuditRecord.Type) =>
              Effect.sync(() => {
                records.push(record);
              })
          ),
        }),
        Effect.provide(fake.host),
        Effect.provideService(CurrentCaller, "synthetic-session")
      );

      expect(active).toBe(false);
      expect(receipt).toEqual({ accepted: true, verification: "Atomic" });
      expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
        "test.target"
      );
      expect(
        records.map(({ caller, action, outcome }) => [caller, action, outcome])
      ).toEqual([["synthetic-session", "launchApp", "ok"]]);
    })
);

it.effect(
  "a revoked location read drops the payload after the adapter restores foreground",
  () =>
    Effect.gen(function* refusedLocation() {
      const fake = setup(
        fixture([], {
          location: location("person-a", LocationFreshness.cases.Live.make({})),
        })
      );

      let active = true;

      const transition = Effect.fn("Fixture.locationForeground")(
        function* transition(command: typeof ForegroundCommand.Type) {
          const { revision } = yield* fake.driver.inspectAct({});

          return yield* fake.driver.commitAct({
            caller: "fixture-location",
            revision,
            command,
          });
        }
      );

      const foregroundAtRefusal: string[] = [];

      const failure = yield* personLocation({ personId: "person-a" }).pipe(
        Effect.flip,
        Effect.provideService(IphoneDriver, {
          ...fake.driver,
          personLocation: Effect.fn("Fixture.locationReadAndRestore")(
            (input: typeof PersonLocationInput.Type) =>
              Effect.acquireUseRelease(
                transition(
                  ForegroundCommand.cases.LaunchApp.make({ app: "test.people" })
                ),
                Effect.fn("Fixture.readAndRevoke")(function* readAndRevoke() {
                  expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
                    "test.people"
                  );
                  const classified = yield* fake.driver.personLocation(input);

                  active = false;

                  return classified;
                }),
                () =>
                  transition(
                    ForegroundCommand.cases.RestoreForeground.make({})
                  ).pipe(Effect.orDie)
              )
          ),
        }),
        Effect.provideService(IphoneSessions, {
          find: Effect.fn("Fixture.checkLocationAccess")(function* find() {
            if (active) {
              return yield* Effect.succeedSome({
                principalClass: "shitrat-session",
                person: "person-a",
              });
            }

            const current = yield* fake.driver
              .currentApp({})
              .pipe(Effect.orDie);

            foregroundAtRefusal.push(current.app.bundleId);

            return yield* Effect.succeedNone;
          }),
        }),
        Effect.provide(fake.host),
        Effect.provideService(CurrentCaller, "synthetic-session")
      );

      expect(failure).toBeInstanceOf(PrivateContent);
      expect(foregroundAtRefusal).toEqual(["test.origin"]);
      expect(fake.actCommands.map((command) => command._tag)).toEqual([
        "LaunchApp",
        "RestoreForeground",
      ]);
    })
);
