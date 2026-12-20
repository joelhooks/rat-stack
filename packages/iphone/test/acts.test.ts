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
import {
  ActCommit,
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
import vectors from "../vectors/act-location.v1.json" with { type: "json" };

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

it.effect("the fake passes the published act and location vectors", () =>
  Effect.gen(function* conformance() {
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
      ["blocked-share-button", fixture([element("Don't Share")])],
      ["location-permission-alert", fixture([], { alerts: [locationAlert] })],
      ["origin-app", fixture([])],
      [
        "owned-live-location-with-ocr",
        fixture([], {
          location: location("person-a", LocationFreshness.cases.Live.make({})),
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
      "other-owned-details-button",
      fixture([], { elements: { elements: [privateTarget], truncated: false } })
    );

    const results = yield* runIphoneActionVectors(
      suite,
      Effect.fnUntraced(function* open(vector) {
        const fault = faults.get(vector.fixture);

        const phone =
          fault === undefined ? fixtures.get(vector.fixture) : ready;

        if (phone === undefined) {
          return yield* Effect.fail("Missing synthetic fixture");
        }

        const fake = makeFakePhone(phone);

        return {
          driver:
            fault === undefined
              ? fake.driver
              : {
                  ...fake.driver,
                  commitAct: Effect.fn("Fixture.commitFault")(() =>
                    Effect.fail(fault)
                  ),
                  personLocation: Effect.fn("Fixture.locationFault")(() =>
                    Effect.fail(fault)
                  ),
                },
          commands: Effect.sync(() =>
            fake.actCommands.map((command) => command._tag)
          ),
        };
      })
    );

    expect(results).toEqual(
      suite.cases.map(({ id }) => ({ id, failures: [] }))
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
  "an unallowlisted alert is never dismissed",
  {
    app: Schema.Int,
    kind: Schema.Literals(["LocationPermission", "Unknown"]),
    includeOther: Schema.Boolean,
  },
  ({ app, kind, includeOther }) =>
    Effect.gen(function* alertRefusal() {
      const fake = setup(fixture([], { alerts: [{ ...locationAlert, kind }] }));

      const base = { app: `test.app${app}` };

      const input = includeOther
        ? {
            ...base,
            dismissAlerts: [
              kind === "Unknown" ? "LocationPermission" : "Unknown",
            ] as const,
          }
        : base;

      const result = yield* Effect.result(
        launchApp(input).pipe(
          Effect.provide(fake.host),
          Effect.provideService(CurrentCaller, "session-a")
        )
      );

      expect(fake.actCommands).toEqual([]);
      const failure = Result.isFailure(result) ? result.failure : null;
      expect(failure).toHaveProperty("_tag", "SystemAlert");
      expect(failure).toHaveProperty("kind", kind);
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

it.effect(
  "a failed dismissal authorization survives a healthy final session check",
  () =>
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
      expect(lookups).toBe(3);
      expect(fake.calls).toContain("inspectAct");
      expect(fake.calls).not.toContain("commitAct");
      expect((yield* fake.driver.currentApp({})).app.bundleId).toBe(
        "test.origin"
      );
    })
);
