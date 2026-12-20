import { expect, it } from "@effect/vitest";
import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";

import {
  NonPersonal,
  Owned,
  PrivateContent,
  SensitiveScreen,
  UnknownVisibility,
  VerifiedScreen,
} from "../src/driver.js";
import type { Visibility } from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import type { FakePhone } from "../src/fake.js";
import {
  accessibilityTree,
  currentApp,
  IphoneAudit,
  IphoneSessions,
  screenshot,
} from "../src/reads.js";
import type { IphoneAuditRecord } from "../src/reads.js";
import { jpeg as image } from "./fixtures/jpeg.js";

const element = (label: string) => ({
  type: "StaticText",
  label,
  value: null,
  id: "synthetic",
  center: { x: 25, y: 25 },
  size: { width: 10, height: 10 },
  truncated: false,
});

const publicView = NonPersonal.make({});

const phone = (visibility: typeof Visibility.Type = publicView): FakePhone => ({
  locked: false,
  screenshot: VerifiedScreen.make({ visibility, image }),
  elements: {
    truncated: false,
    elements: [
      { element: element("personal canary"), visibility },
      { element: element("public canary"), visibility: publicView },
    ],
  },
  currentApp: { app: { bundleId: "test.personal" }, visibility },
});

const setup = (state: FakePhone, person: string) => {
  const fake = makeFakePhone(state);
  const records: (typeof IphoneAuditRecord.Type)[] = [];

  const layer = Layer.mergeAll(
    fake.layer,
    Layer.succeed(IphoneSessions, {
      find: Effect.fn("TestSessions.find")(() =>
        Effect.succeedSome({
          principalClass: "shitrat-session",
          person,
        } as const)
      ),
    }),
    Layer.succeed(IphoneAudit, {
      record: Effect.fn("TestAudit.record")(
        (record: typeof IphoneAuditRecord.Type) =>
          Effect.sync(() => {
            records.push(record);
          })
      ),
    })
  );

  return { ...fake, records, layer };
};

it.effect.prop(
  "elements, app and image disclose owned data only to its owner",
  {
    n: Schema.Int,
    m: Schema.Int,
    classification: Schema.Literals(["same", "other", "unknown"]),
  },
  ({ n, m, classification }) =>
    Effect.gen(function* property() {
      const person = `reader-${n}`;
      const eligible = classification === "same";

      const visibility =
        classification === "unknown"
          ? UnknownVisibility.make({})
          : Owned.make({ owner: eligible ? person : `other-${m}` });

      const { layer } = setup(phone(visibility), person);

      const proof = Effect.gen(function* disclose() {
        const tree = yield* accessibilityTree({});
        const shot = yield* Effect.result(screenshot({}));
        const app = yield* Effect.result(currentApp({}));
        expect(tree.elements.map(({ label }) => label)).toEqual(
          eligible ? ["personal canary", "public canary"] : ["public canary"]
        );

        if (eligible) {
          expect(shot).toMatchObject({ success: image });
          expect(app).toMatchObject({ success: { bundleId: "test.personal" } });
        } else {
          expect(shot).toMatchObject({ failure: new PrivateContent() });
          expect(app).toMatchObject({ failure: new PrivateContent() });
        }
      });

      yield* proof.pipe(
        Effect.provideService(CurrentCaller, "synthetic-session"),
        Effect.provide(layer)
      );
    })
);

it.effect.prop(
  "scrubs generated codes in labels, ids, values and notification text",
  {
    code: Schema.Int.check(
      Schema.isBetween({ minimum: 100_000, maximum: 999_999 })
    ),
    separator: Schema.Literals(["", " ", "-", "."]),
  },
  ({ code, separator }) =>
    Effect.gen(function* proof() {
      const token = String(code).split("").join(separator);

      const { layer } = setup(
        {
          ...phone(),
          elements: {
            truncated: false,
            elements: [
              {
                element: {
                  ...element(`Notification: ${token} to continue`),
                  id: token,
                  value: token,
                },
                visibility: publicView,
              },
              {
                element: {
                  ...element("Verification code"),
                  value: "opaque-alphanum",
                },
                visibility: publicView,
              },
            ],
          },
        },
        "owner"
      );

      const tree = yield* accessibilityTree({}).pipe(
        Effect.provideService(CurrentCaller, "synthetic-session"),
        Effect.provide(layer)
      );

      expect(tree.elements).toHaveLength(2);
      expect(JSON.stringify(tree)).not.toContain(token);
      expect(JSON.stringify(tree)).not.toContain("opaque-alphanum");
    })
);

it.effect(
  "does not touch reads or unlock on a locked phone, with explicit or default no-wake",
  () =>
    Effect.gen(function* lockedPhone() {
      const { calls, layer } = setup({ ...phone(), locked: true }, "owner");

      const reads = Effect.gen(function* lockedReads() {
        for (const read of [
          Effect.flip(screenshot({ wake: false })),
          Effect.flip(accessibilityTree({ wake: false })),
          Effect.flip(currentApp({})),
        ]) {
          expect(yield* read).toHaveProperty("_tag", "Locked");
        }
      });

      yield* reads.pipe(
        Effect.provideService(CurrentCaller, "synthetic-session"),
        Effect.provide(layer)
      );
      expect(calls).toEqual(["status", "status", "status"]);
    })
);

it.effect("refuses malformed, non-JPEG and oversized camera payloads", () =>
  Effect.gen(function* checkImage() {
    const state = phone();
    const valid = VerifiedScreen.make({ visibility: publicView, image });

    for (const base64 of [
      "****",
      "aGVsbG8=",
      `/9j/${"AAAA".repeat(349_525)}`,
    ]) {
      const { layer } = setup(
        { ...state, screenshot: { ...valid, image: { ...image, base64 } } },
        "owner"
      );

      const error = yield* Effect.flip(
        screenshot({}).pipe(
          Effect.provide(layer),
          Effect.provideService(CurrentCaller, "synthetic-session")
        )
      );

      expect(error).toHaveProperty("_tag", "Unavailable");
    }
  })
);

it.effect(
  "a sensitive sheet refuses even a crop; audit and span store only the decision",
  () =>
    Effect.gen(function* auditedReads() {
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const { records, layer } = setup(
        { ...phone(), screenshot: SensitiveScreen.make({}) },
        "owner"
      );

      const reads = Effect.gen(function* readTwice() {
        expect(
          yield* Effect.flip(
            screenshot({ region: { x: 5, y: 5, width: 20, height: 20 } })
          )
        ).toHaveProperty("_tag", "SensitiveSheet");
        const tree = yield* accessibilityTree({});
        expect(tree.elements[0]?.label).toBe("personal canary");
      });

      yield* reads.pipe(
        Effect.provide(layer),
        Effect.provideService(CurrentCaller, "synthetic-session"),
        Effect.withTracer(tracer)
      );
      expect(records.every(({ time }) => Number.isFinite(time))).toBe(true);
      expect(
        records.map(({ caller, action, outcome }) => ({
          caller,
          action,
          outcome,
        }))
      ).toEqual([
        {
          caller: "synthetic-session",
          action: "screenshot",
          outcome: "SensitiveSheet",
        },
        {
          caller: "synthetic-session",
          action: "accessibilityTree",
          outcome: "ok",
        },
      ]);
      expect(
        spans.map(({ name, attributes }) => [name, [...attributes]])
      ).toEqual([
        ["Iphone.read.audit", [["outcome", "SensitiveSheet"]]],
        ["Iphone.read.audit", [["outcome", "ok"]]],
      ]);
      expect(
        spans.map(
          ({ status }) =>
            Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
        )
      ).toEqual([true, false]);

      const ended = spans.flatMap(({ status }) =>
        Predicate.isTagged(status, "Ended") ? [status.exit] : []
      );

      expect(
        ended.map((exit) =>
          Exit.isFailure(exit)
            ? Option.getOrNull(Cause.findErrorOption(exit.cause))
            : exit.value
        )
      ).toEqual(["SensitiveSheet", undefined]);
    })
);
