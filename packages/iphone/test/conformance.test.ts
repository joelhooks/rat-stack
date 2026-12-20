import { expect, it } from "@effect/vitest";
import { Effect, Match, Schema } from "effect";

import { IphoneReadVectors, runIphoneReadVectors } from "../src/conformance.js";
import {
  DeveloperModeOff,
  Disconnected,
  NonPersonal,
  Owned,
  SensitiveScreen,
  UnknownVisibility,
  Unavailable,
  UnverifiedScreen,
  VerifiedScreen,
} from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import vectors from "../vectors/read.v1.json" with { type: "json" };
import { jpeg } from "./fixtures/jpeg.js";

const decodeVectors = Schema.decodeUnknownEffect(IphoneReadVectors, {
  onExcessProperty: "error",
});

it.effect(
  "runs every published driver vector against observable fake behavior",
  () =>
    Effect.gen(function* checkVectors() {
      const suite = yield* decodeVectors(vectors);

      const results = yield* runIphoneReadVectors(
        suite,
        Effect.fnUntraced(function* fixture({ id }) {
          const locked = [
            "locked-default",
            "locked-no-wake",
            "status-locked",
          ].includes(id);

          const failure = Match.value(id).pipe(
            Match.when("disconnected", () => new Disconnected()),
            Match.when("developer-mode", () => new DeveloperModeOff()),
            Match.when("provider-fault", () => new Unavailable()),
            Match.orElse(() => null)
          );

          const screenshot = Match.value(id).pipe(
            Match.whenOr("secure-field", "two-factor-alert", () =>
              SensitiveScreen.make({})
            ),
            Match.when("screen-race", () => UnverifiedScreen.make({})),
            Match.orElse(() =>
              VerifiedScreen.make({
                image: jpeg,
                visibility: NonPersonal.make({}),
              })
            )
          );

          const visibility =
            id === "owned-element"
              ? Owned.make({ owner: "person-a" })
              : UnknownVisibility.make({});

          const fixtureState = {
            locked,
            screenshot,
            elements: {
              truncated: false,
              elements: [
                {
                  visibility,
                  element: {
                    type: "StaticText",
                    label: "synthetic fixture",
                    id: null,
                    value: null,
                    center: { x: 0, y: 0 },
                    size: { width: 1, height: 1 },
                    truncated: false,
                  },
                },
              ],
            },
            currentApp: {
              app: { bundleId: "test.app" },
              visibility: NonPersonal.make({}),
            },
          };

          const fake = makeFakePhone(
            failure === null ? fixtureState : { ...fixtureState, failure }
          );

          if (id === "lock-race") {
            const status = yield* fake.driver.status();
            expect(status.locked).toBe(false);
            yield* fake.lock;
          }

          return yield* Effect.succeed({
            driver: fake.driver,
            observe: Effect.sync(() => ({
              captureCount: fake.calls.filter(
                (action) => action === "screenshot" || action === "elements"
              ).length,
              unlockCount: fake.calls.filter((action) => action === "unlock")
                .length,
            })),
          });
        })
      );

      expect(results).toHaveLength(13);
      expect(results.filter(({ failures }) => failures.length > 0)).toEqual([]);
    })
);
