import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { resultCount } from "../src/features/docs-copy.js";

const count = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 0 }))
);

it.prop(
  "the result line says how many are shown whenever search holds more back",
  { hidden: count, shown: count },
  ({ hidden, shown }) => {
    const total = shown + hidden;
    const text = resultCount(shown, total);

    expect(text).toContain(String(total));
    expect(text.startsWith("Showing")).toBe(hidden > 0);
  }
);
