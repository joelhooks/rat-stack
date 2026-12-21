import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { filterSyntheticMap } from "./fixtures/people.js";

const NameWord = Schema.NonEmptyArray(
  Schema.Literals(["a", "b", "c", "é", "ñ"])
);

it.prop(
  "drops map text containing any word from an unselected person's name",
  { names: Schema.NonEmptyArray(Schema.Tuple([NameWord, NameWord])) },
  ({ names }) => {
    const people = names.map(
      ([first, last]) => `${first.join("")} ${last.join("")}`
    );

    const privateLines = names.flatMap(([first, last]) => [
      `${first.join("").toUpperCase().normalize("NFD")} Avenue`,
      `Station (${last.join("")})`,
    ]);

    const publicLine = "Fixture Library";

    const map = filterSyntheticMap(
      {
        region: "Test Region",
        streets: [...privateLines, publicLine],
        features: [...privateLines, publicLine].map((label) => ({
          label,
          distancePx: 12,
        })),
        observedAt: 5000,
      },
      people
    );

    expect(map.streets).toEqual([publicLine]);
    expect(map.features).toEqual([{ label: publicLine, distancePx: 12 }]);
  }
);
