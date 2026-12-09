import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ADOPTION_BUCKET_MIN,
  bucketed,
} from "../src/Shelf/SwagAdoption.query.ts";

const names = ["fence", "alchemy", "other", "template"] as const;

const Seen = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 }));

const countOf = (values: readonly string[], value: string) =>
  values.filter((seen) => seen === value).length;

it.prop(
  "an adoption column names only values seen at least the minimum times, keeps every request counted, and shows the most common named values up to its limit",
  {
    seen: Schema.Tuple([Seen, Seen, Seen, Seen]),
    top: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
  },
  ({ seen, top }) => {
    const values = names.flatMap((name, index) =>
      Array.from({ length: seen[index] ?? 0 }, () => name)
    );

    const buckets = bucketed(values, top);
    const named = buckets.filter(({ value }) => value !== "other");
    const folded = buckets.filter(({ value }) => value === "other");

    expect(buckets.reduce((sum, { count }) => sum + count, 0)).toBe(
      values.length
    );
    expect(folded.length).toBeLessThanOrEqual(1);
    expect(buckets.at(-1)?.value === "other" || folded.length === 0).toBe(true);
    expect(named.length).toBeLessThanOrEqual(top);

    for (const bucket of named) {
      expect(bucket.count).toBeGreaterThanOrEqual(ADOPTION_BUCKET_MIN);
      expect(bucket.count).toBe(countOf(values, bucket.value));
    }

    const hidden = [...new Set(values)].filter(
      (value) =>
        value !== "other" &&
        countOf(values, value) >= ADOPTION_BUCKET_MIN &&
        !named.some((bucket) => bucket.value === value)
    );

    for (const value of hidden) {
      expect(named.length, value).toBe(top);
      expect(
        named.every(({ count }) => count >= countOf(values, value)),
        value
      ).toBe(true);
    }
  }
);
