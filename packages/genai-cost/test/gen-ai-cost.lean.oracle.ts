import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { runChild } from "../scripts/run-child.ts";
import { price, raw, result, span, count } from "./fixtures.js";

const Bill = Schema.Struct({
  fresh: Schema.Int,
  read: Schema.Int,
  write: Schema.Int,
  output: Schema.Int,
  amount: Schema.String,
});

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ raw: Bill, span: Schema.NullOr(Bill) }))
  )
);

const row = Arbitrary.all([
  count,
  count,
  count,
  count,
  count,
  count,
  count,
  count,
]);

type Row = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const cases = (sample: Row): readonly Row[] => {
  const [i, r, w, o, f, a, b, c] = sample;

  return [sample, [i + r + w, r, w, o, f, a, b, c], [i, i, 1, o, f, a, b, c]];
};

const compare = Effect.fnUntraced(function* compare(
  rows: readonly Row[],
  failingMode?: string
) {
  const output = yield* runChild(
    ChildProcess.make(
      `${import.meta.dirname}/../formal/.lake/build/bin/genai-cost-oracle`,
      [],
      { stdin: Stream.succeed(JSON.stringify(rows)).pipe(Stream.encodeText) }
    )
  );

  const expected = yield* decode(output);
  expect(expected).toHaveLength(rows.length);

  for (const [index, input] of rows.entries()) {
    const [i, r, w, o, f, a, b, c] = input;

    const prices = [
      { ...price, fresh: f, read: a, write: { "5m": b }, output: c },
    ];

    for (const [mode, request] of Object.entries({
      raw: raw(i, r, w, o),
      span: span(i, r, w, o),
    })) {
      if (failingMode !== undefined && mode !== failingMode) {
        continue;
      }

      const actual = result({ ...request, prices });

      const bill =
        mode === "raw" ? expected[index]?.raw : expected[index]?.span;

      const observed = Schema.is(Schema.String)(actual)
        ? actual
        : { ...actual.buckets, amount: actual.amount };

      const wanted = bill === null ? "ImpossibleCounts" : bill;

      if (!isDeepStrictEqual(observed, wanted)) {
        return { mode, row: input, observed, wanted };
      }
    }
  }

  return null;
}, Effect.provide(NodeServices.layer));

const smallerRows = ([i, r, w, o, f, a, b, c]: Row): Row[] =>
  [
    0, 1, 2, 10, 100, 1000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000,
  ].map((limit): Row => {
    const shrink = (n: number) => Math.min(n, limit);

    return [
      shrink(i),
      shrink(r),
      shrink(w),
      shrink(o),
      shrink(f),
      shrink(a),
      shrink(b),
      shrink(c),
    ];
  });

it.effect("both decoders and exact bills agree with Lean", () =>
  Effect.gen(function* compareBatch() {
    const samples = yield* Arbitrary.sampleEffect(row, { count: 50 });
    expect(samples).toHaveLength(50);
    const failure = yield* compare(samples.flatMap(cases));

    if (failure) {
      const smallest =
        (yield* compare(smallerRows(failure.row), failure.mode)) ?? failure;

      expect(
        smallest.observed,
        `${smallest.mode} counts and rates: ${JSON.stringify(smallest.row)}`
      ).toStrictEqual(smallest.wanted);
    }
  })
);
