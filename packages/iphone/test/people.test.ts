import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { runIphoneActionVectors } from "../src/conformance.js";
import {
  LocationFreshness,
  NonPersonal,
  PersonLocationInput,
  UnverifiedScreen,
} from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import { baseScene, openPeopleScene } from "./fixtures/people.js";

const NameWord = Schema.NonEmptyArray(
  Schema.Literals(["a", "b", "c", "é", "ñ", "7"])
);

const Locate = Schema.TaggedStruct("personLocation", {
  input: PersonLocationInput,
});

it.effect.prop(
  "generated shared People lists select only the attested row and never leak another name word",
  {
    names: Schema.NonEmptyArray(Schema.Tuple([NameWord, NameWord])),
    ordinal: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
  },
  ({ names, ordinal }) =>
    Effect.gen(function* checkPeople() {
      const others = names.map(
        ([first, last]) => `z${first.join("")} z${last.join("")}`
      );

      const privateLines = names.flatMap(([first, last]) => [
        `Z${first.join("").toUpperCase().normalize("NFD")} Avenue`,
        `Station (z${last.join("")})`,
      ]);

      const rows = [...others];
      const selected = ordinal % (rows.length + 1);
      rows.splice(selected, 0, baseScene.attestedName);

      const currentApp = {
        app: { bundleId: "test.origin" },
        visibility: NonPersonal.make({}),
      };

      const fake = makeFakePhone({
        locked: false,
        screenshot: UnverifiedScreen.make({}),
        elements: { elements: [], truncated: false },
        currentApp,
      });

      const scene = {
        ...baseScene,
        rows,
        map: {
          ...baseScene.map,
          streets: [...privateLines, ...baseScene.map.streets],
          features: [
            ...privateLines.map((label) => ({ label, distancePx: 12 })),
            ...baseScene.map.features,
          ],
        },
      };

      const report = yield* runIphoneActionVectors(
        {
          version: 2,
          cases: [
            {
              id: "generated-people-list",
              fixture: "generated",
              servedPerson: "person-a",
              steps: [
                {
                  step: Locate.make({
                    input: { personId: "person-a", select: true },
                  }),
                  expect: {
                    outcome: "ok",
                    location: {
                      ...baseScene.map,
                      city: "Sampleton",
                      region: "Cedar County",
                      freshness: LocationFreshness.cases.Live.make({}),
                    },
                  },
                },
              ],
              attempts: [],
              commands: [],
              foreground: currentApp.app.bundleId,
              selectedRows: [selected],
              excludedNames: others,
            },
          ],
        },
        { verification: "atomic" },
        () =>
          Effect.succeed({
            ...openPeopleScene([scene], fake.driver),
            attempts: Effect.succeed([]),
            commands: Effect.succeed([]),
          })
      );

      const serialized = JSON.stringify(report).normalize("NFC").toLowerCase();

      for (const name of others) {
        for (const word of name.normalize("NFC").toLowerCase().split(" ")) {
          expect(serialized).not.toContain(word);
        }
      }

      expect(report).toEqual([{ id: "generated-people-list", failures: [] }]);
    })
);
