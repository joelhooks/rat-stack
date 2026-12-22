import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import { Effect, Exit, Layer, Option, Predicate, Result, Tracer } from "effect";

import {
  makeMcpClient,
  serverLayer,
} from "../../capability/test/mcp-harness.js";
import {
  ActReceipt,
  AmbiguousElement,
  ClassifiedPersonLocation,
  ForegroundCommand,
  IphoneDriver,
  IncompletePeopleTree,
  LocationFreshness,
  NonPersonal,
  Owned,
  SensitiveScreen,
  VerifiedScreen,
} from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import {
  IphoneAudit,
  IphoneSessions,
  iphoneReadSurfaces,
  iphoneSurfaces,
} from "../src/index.js";
import type { IphoneAuditRecord } from "../src/index.js";
import { jpeg } from "./fixtures/jpeg.js";

const label = "synthetic private label";

const text = "synthetic private text";

const allowed = { authorization: "session" };

const treeTool = "iphone_accessibility_tree";

const shotTool = "iphone_screenshot";

const appTool = "iphone_current_app";

const guest = (tool: string) => ({ code: `return await tools.${tool}({});` });

const sandbox = layerSubprocess().pipe(Layer.provide(NodeServices.layer));

const setup = (revokeDuringRead = false, revokeAfterIdentify = false) => {
  let live = true;
  let sensitive = false;
  let locationFailure: AmbiguousElement | IncompletePeopleTree | undefined;
  const records: (typeof IphoneAuditRecord.Type)[] = [];

  const observedLocation = {
    city: "Sampleton",
    region: "Test Region",
    freshness: LocationFreshness.cases.Now.make({}),
    features: [{ label: "Fixture Library", distancePx: 20 }],
    streets: ["Example District"],
    observedAt: 5000,
  };

  const fake = makeFakePhone({
    locked: false,
    screenshot: VerifiedScreen.make({
      image: jpeg,
      visibility: NonPersonal.make({}),
    }),
    elements: {
      elements: [
        {
          visibility: Owned.make({ owner: "owner" }),
          element: {
            type: "StaticText",
            label,
            id: null,
            value: text,
            center: { x: 1, y: 1 },
            size: { width: 1, height: 1 },
            truncated: false,
          },
        },
      ],
      truncated: false,
    },
    location: ClassifiedPersonLocation.cases.Owned.make({
      owner: "owner",
      location: { ...observedLocation, area: "Unexpected District" },
    }),
    selectedLocation: ClassifiedPersonLocation.cases.Owned.make({
      owner: "owner",
      location: {
        ...observedLocation,
        freshness: LocationFreshness.cases.Live.make({}),
        area: "Juniper District",
        streets: ["Example Avenue"],
      },
    }),
    currentApp: {
      app: { bundleId: "test.settings" },
      visibility: Owned.make({ owner: "owner" }),
    },
  });

  const runtime = Layer.mergeAll(
    Layer.succeed(
      IphoneDriver,
      IphoneDriver.of({
        ...fake.driver,
        personLocation: Effect.fn("TestDriver.personLocation")((input) =>
          locationFailure === undefined
            ? fake.driver.personLocation(input)
            : Effect.fail(locationFailure)
        ),
        commitAct: Effect.fn("TestDriver.commitAct")(
          function* commitAct(input) {
            const receipt = yield* fake.driver.commitAct(input);

            return ForegroundCommand.guards.TapElement(input.command)
              ? ActReceipt.make({
                  accepted: true,
                  verification: "PostMismatch",
                })
              : receipt;
          }
        ),
        currentApp: Effect.fn("TestDriver.currentApp")(
          function* readApp(input) {
            const result = yield* fake.driver.currentApp(input);

            if (revokeDuringRead) {
              live = false;
            }

            return result;
          }
        ),
        screenshot: Effect.fn("TestDriver.screenshot")(
          function* capture(input) {
            const result = yield* fake.driver.screenshot(input);

            return sensitive ? SensitiveScreen.make({}) : result;
          }
        ),
      })
    ),
    Layer.succeed(IphoneAudit, {
      record: Effect.fn("TestAudit.record")(
        (record: typeof IphoneAuditRecord.Type) =>
          Effect.sync(() => {
            records.push(record);
          })
      ),
    }),
    Layer.succeed(IphoneSessions, {
      find: Effect.fn("TestSessions.find")((caller: string) =>
        Effect.sync(() => {
          if (caller === "other-session") {
            return Option.some({
              principalClass: "other-session",
              person: "owner",
            });
          }

          if (caller === "session" && live) {
            if (revokeAfterIdentify) {
              live = false;
            }

            return Option.some({
              principalClass: "shitrat-session",
              person: "owner",
            });
          }

          return Option.none();
        })
      ),
    })
  );

  const surfaces = iphoneReadSurfaces(({ authorization }) =>
    Effect.succeed(authorization)
  );

  const app = surfaces.mcp(serverLayer).pipe(Layer.provide(runtime));

  const full = iphoneSurfaces(
    Effect.fn("Fixture.authenticate")(({ authorization }) =>
      Effect.succeed(authorization)
    )
  );

  return {
    full,
    calls: fake.calls,
    records,
    surfaces,
    app,
    runtime,
    failLocation: (failure: AmbiguousElement | IncompletePeopleTree) => {
      locationFailure = failure;
    },
    revoke: () => {
      live = false;
    },
    protect: () => {
      sensitive = true;
    },
  };
};

it.effect(
  "pre-entry denials never list, touch the driver, or write an admitted-read audit",
  () =>
    Effect.gen(function* denyRequests() {
      const { app, calls, records, revoke, runtime, surfaces } = setup();
      const client = yield* makeMcpClient(app, () => allowed);
      expect(
        (yield* client["tools/list"]({})).tools
          .map(({ name }) => name)
          .toSorted()
      ).toEqual([treeTool, appTool, shotTool]);
      expect(
        yield* surfaces.codeMode
          .declarations(allowed)
          .pipe(Effect.provide(runtime))
      ).toContain(appTool);
      const call = { name: appTool, arguments: {} };

      const deny = Effect.fnUntraced(function* checkDenied(
        headers: typeof allowed,
        mcp: typeof client
      ) {
        expect((yield* mcp["tools/list"]({})).tools).toEqual([]);
        expect(
          JSON.stringify(yield* Effect.result(mcp["tools/call"](call)))
        ).not.toContain("test.settings");
        expect(
          yield* surfaces.codeMode
            .declarations(headers)
            .pipe(Effect.provide(runtime))
        ).toBeUndefined();
        expect(
          yield* Effect.flip(
            surfaces.codeMode
              .execute(headers, guest(appTool))
              .pipe(Effect.provide(runtime))
          )
        ).toHaveProperty("_tag", "AuthorizationDenied");
        expect(calls).toEqual([]);
        expect(records).toEqual([]);
      });

      for (const headers of [
        { authorization: "other-session" },
        { authorization: "unknown-session" },
      ]) {
        const denied = yield* makeMcpClient(app, () => headers);
        yield* deny(headers, denied);
      }

      revoke();
      yield* deny(allowed, client);
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "revocation between identification and listing removes every eligible tool",
  () =>
    Effect.gen(function* revokedDiscovery() {
      const { app, calls, records } = setup(false, true);
      const client = yield* makeMcpClient(app, () => allowed);
      expect((yield* client["tools/list"]({})).tools).toEqual([]);
      expect(calls).toEqual([]);
      expect(records).toEqual([]);
    })
);

it.effect(
  "a driver read that revokes its caller drops the result before delivery",
  () =>
    Effect.gen(function* revokeInFlight() {
      const { app, calls, records } = setup(true);
      const mcp = yield* makeMcpClient(app, () => allowed);

      const mcpResult = yield* mcp["tools/call"]({
        name: appTool,
        arguments: {},
      });

      expect(JSON.stringify(mcpResult)).toContain("PrivateContent");
      expect(JSON.stringify(mcpResult)).not.toContain("test.settings");
      expect(calls).toEqual(["status", "currentApp"]);
      expect(records.map(({ outcome }) => outcome)).toEqual(["PrivateContent"]);

      const other = setup(true);

      const codeResult = yield* Effect.result(
        other.surfaces.codeMode
          .execute(allowed, guest(appTool))
          .pipe(Effect.provide(other.runtime))
      );

      expect(JSON.stringify(codeResult)).toContain("PrivateContent");
      expect(JSON.stringify(codeResult)).not.toContain("test.settings");
      expect(other.calls).toEqual(["status", "currentApp"]);
      expect(other.records.map(({ outcome }) => outcome)).toEqual([
        "PrivateContent",
      ]);
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "both caller projections deliver reads without recording their content, including on refusal",
  () =>
    Effect.gen(function* tracedRequests() {
      const { app, records, protect, runtime, surfaces } = setup();
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const code = (name: string) =>
        surfaces.codeMode
          .execute(allowed, guest(name))
          .pipe(Effect.provide(runtime));

      const exercise = Effect.gen(function* exerciseReads() {
        const mcp = yield* makeMcpClient(
          app.pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer))),
          () => allowed
        );

        const call = (name: string) =>
          mcp["tools/call"]({ name, arguments: {} }).pipe(
            Effect.withTracerEnabled(false)
          );

        expect(JSON.stringify(yield* call(shotTool))).toContain(jpeg.base64);
        expect(JSON.stringify(yield* call(treeTool))).toContain(label);
        expect((yield* code(shotTool)).result).toEqual(jpeg);
        expect(JSON.stringify((yield* code(treeTool)).result)).toContain(text);
        protect();
        expect(JSON.stringify(yield* call(shotTool))).toContain(
          "SensitiveSheet"
        );
        expect(JSON.stringify(yield* Effect.result(code(shotTool)))).toContain(
          "SensitiveSheet"
        );
      });

      yield* exercise.pipe(Effect.withTracer(tracer));
      expect(records.map(({ outcome }) => outcome)).toEqual([
        "ok",
        "ok",
        "ok",
        "ok",
        "SensitiveSheet",
        "SensitiveSheet",
      ]);
      expect(
        spans.filter(({ name }) => name === "Iphone.read.audit")
      ).toHaveLength(6);

      for (const span of spans) {
        const observed = JSON.stringify([
          span.name,
          [...span.attributes],
          Predicate.isTagged(span.status, "Ended") ? span.status.exit : null,
        ]);

        expect(observed, span.name).not.toContain(label);
        expect(observed, span.name).not.toContain(text);
        expect(observed, span.name).not.toContain(jpeg.base64);
      }
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "incomplete People trees refuse on both projections and record the reason",
  () =>
    Effect.gen(function* incompleteTree() {
      const { full, records, runtime, failLocation } = setup();
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const mount = full
        .mcp(serverLayer)
        .pipe(
          Layer.provide(runtime),
          Layer.provide(Layer.succeed(Tracer.Tracer, tracer))
        );

      const mcp = yield* makeMcpClient(mount, () => allowed);
      failLocation(new IncompletePeopleTree());

      const name = "iphone_person_location";

      const mcpFailure = yield* mcp["tools/call"]({
        name,
        arguments: { personId: "owner", select: true },
      }).pipe(Effect.withTracerEnabled(false));

      const codeFailure = yield* full.codeMode
        .execute(allowed, {
          code: `return await tools.${name}({ personId: 'owner', select: true });`,
        })
        .pipe(
          Effect.provide(runtime),
          Effect.withTracer(tracer),
          Effect.result
        );

      expect(mcpFailure.isError).toBe(true);
      expect
        .soft(JSON.stringify(mcpFailure), "MCP failure encoding")
        .toContain("IncompletePeopleTree");
      expect(Result.isFailure(codeFailure)).toBe(true);
      expect
        .soft(JSON.stringify(codeFailure), "Code Mode failure encoding")
        .toContain("IncompletePeopleTree");
      expect(JSON.stringify(codeFailure)).not.toContain("Sampleton");
      expect(JSON.stringify(mcpFailure)).not.toContain("Sampleton");
      expect(records.map(({ action, outcome }) => [action, outcome])).toEqual([
        ["personLocation", "IncompletePeopleTree"],
        ["personLocation", "IncompletePeopleTree"],
      ]);
      expect(
        spans.flatMap(({ name: spanName, attributes, status }) =>
          spanName === "Iphone.personLocation.audit"
            ? [
                [
                  [...attributes],
                  Predicate.isTagged(status, "Ended") &&
                    Exit.isFailure(status.exit),
                ],
              ]
            : []
        )
      ).toEqual([
        [[["outcome", "IncompletePeopleTree"]], true],
        [[["outcome", "IncompletePeopleTree"]], true],
      ]);
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "the full mount admits session acts and location on both projections without leaking into spans",
  () =>
    Effect.gen(function* projectActs() {
      const { full, records, runtime, calls, failLocation } = setup();
      const launch = "iphone_launch_app";
      const tap = "iphone_tap_element";
      const loc = "iphone_person_location";
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const mount = full
        .mcp(serverLayer)
        .pipe(
          Layer.provide(runtime),
          Layer.provide(Layer.succeed(Tracer.Tracer, tracer))
        );

      const guestHeaders = { authorization: "other-session" };
      const guestMcp = yield* makeMcpClient(mount, () => guestHeaders);
      expect((yield* guestMcp["tools/list"]({})).tools).toEqual([]);
      yield* Effect.result(
        guestMcp["tools/call"]({
          name: launch,
          arguments: { app: "test.secret-app" },
        })
      );
      expect(
        yield* full.codeMode
          .declarations(guestHeaders)
          .pipe(Effect.provide(runtime))
      ).toBeUndefined();
      yield* Effect.result(
        full.codeMode
          .execute(guestHeaders, {
            code: `return await tools.${loc}({personId: 'owner'});`,
          })
          .pipe(Effect.provide(runtime))
      );
      expect(calls).toEqual([]);
      expect(records).toEqual([]);

      const mcp = yield* makeMcpClient(mount, () => allowed);
      expect(
        (yield* mcp["tools/list"]({})).tools.map(({ name }) => name)
      ).toEqual(
        expect.arrayContaining([
          launch,
          tap,
          loc,
          "iphone_press_button",
          "iphone_restore_foreground",
        ])
      );

      const mcpLaunch = yield* mcp["tools/call"]({
        name: launch,
        arguments: { app: "test.secret-app" },
      }).pipe(Effect.withTracerEnabled(false));

      expect(JSON.stringify(mcpLaunch)).toContain("Atomic");

      const mcpLocation = yield* mcp["tools/call"]({
        name: loc,
        arguments: { personId: "owner", select: true },
      }).pipe(Effect.withTracerEnabled(false));

      expect(JSON.stringify(mcpLocation)).toContain("Example Avenue");
      expect(mcpLocation.structuredContent).toMatchObject({
        area: "Juniper District",
      });

      const mcpUnselected = yield* mcp["tools/call"]({
        name: loc,
        arguments: { personId: "owner" },
      }).pipe(Effect.withTracerEnabled(false));

      expect(mcpUnselected.structuredContent).toMatchObject({
        streets: ["Example District"],
      });
      expect(mcpUnselected.structuredContent).not.toHaveProperty("area");

      const code = Effect.fnUntraced(function* execute(source: string) {
        return yield* full.codeMode
          .execute(allowed, { code: source })
          .pipe(Effect.provide(runtime), Effect.withTracer(tracer));
      });

      expect(
        (yield* code(
          `return await tools.${tap}({kind:'StaticText',label:${JSON.stringify(label)}});`
        )).result
      ).toEqual({ accepted: true, verification: "PostMismatch" });

      const unselected = yield* code(
        `return await tools.${loc}({personId:'owner'});`
      );

      expect(unselected.result).toMatchObject({
        streets: ["Example District"],
        freshness: LocationFreshness.cases.Now.make({}),
      });
      expect(unselected.result).not.toHaveProperty("area");

      const selected = yield* code(
        `return await tools.${loc}({personId:'owner',select:true});`
      );

      expect(selected.result).toMatchObject({ area: "Juniper District" });
      expect(
        JSON.stringify(
          yield* Effect.result(
            code(`return await tools.${tap}({kind:'Button',label:'Pay now'});`)
          )
        )
      ).toContain("RefusedLabel");
      expect(
        JSON.stringify(
          yield* Effect.result(
            code(`return await tools.${loc}({personId:'other-person'});`)
          )
        )
      ).toContain("PrivateContent");

      failLocation(new AmbiguousElement());

      const ambiguousMcp = yield* mcp["tools/call"]({
        name: loc,
        arguments: { personId: "owner" },
      }).pipe(Effect.withTracerEnabled(false));

      expect(ambiguousMcp.isError).toBe(true);
      expect(JSON.stringify(ambiguousMcp)).toContain("AmbiguousElement");
      expect(
        JSON.stringify(
          yield* Effect.result(
            code(`return await tools.${loc}({personId:'owner'});`)
          )
        )
      ).toContain("AmbiguousElement");

      expect(
        records.map(({ caller, action, outcome }) => [caller, action, outcome])
      ).toEqual([
        ["session", "launchApp", "ok"],
        ["session", "personLocation", "ok"],
        ["session", "personLocation", "ok"],
        ["session", "tapElement", "PostMismatch"],
        ["session", "personLocation", "ok"],
        ["session", "personLocation", "ok"],
        ["session", "tapElement", "RefusedLabel"],
        ["session", "personLocation", "PrivateContent"],
        ["session", "personLocation", "AmbiguousElement"],
        ["session", "personLocation", "AmbiguousElement"],
      ]);

      const observed = spans.flatMap(
        ({ name, attributes, status, parent, links }) => {
          if (!name.startsWith("Iphone.")) {
            return [];
          }

          expect(Option.isNone(parent)).toBe(true);
          expect(links).toEqual([]);
          expect(Predicate.isTagged(status, "Ended")).toBe(true);

          return [
            [
              name,
              [...attributes],
              Predicate.isTagged(status, "Ended") &&
                Exit.isSuccess(status.exit),
            ],
          ];
        }
      );

      expect(observed).toEqual([
        ["Iphone.act.audit", [["outcome", "ok"]], true],
        ["Iphone.personLocation.audit", [["outcome", "ok"]], true],
        ["Iphone.personLocation.audit", [["outcome", "ok"]], true],
        ["Iphone.act.audit", [["outcome", "PostMismatch"]], false],
        ["Iphone.personLocation.audit", [["outcome", "ok"]], true],
        ["Iphone.personLocation.audit", [["outcome", "ok"]], true],
        ["Iphone.act.audit", [["outcome", "RefusedLabel"]], false],
        ["Iphone.personLocation.audit", [["outcome", "PrivateContent"]], false],
        [
          "Iphone.personLocation.audit",
          [["outcome", "AmbiguousElement"]],
          false,
        ],
        [
          "Iphone.personLocation.audit",
          [["outcome", "AmbiguousElement"]],
          false,
        ],
      ]);
    }).pipe(Effect.provide(sandbox))
);
