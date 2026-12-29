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

const compare = Effect.fnUntraced(function* compare(
  rows: readonly (readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ])[]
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

  for (const [index, [i, r, w, o, f, a, b, c]] of rows.entries()) {
    const prices = [
      { ...price, fresh: f, read: a, write: { "5m": b }, output: c },
    ];

    for (const [mode, request] of Object.entries({
      raw: raw(i, r, w, o),
      span: span(i, r, w, o),
    })) {
      const actual = result({ ...request, prices });

      const bill =
        mode === "raw" ? expected[index]?.raw : expected[index]?.span;

      expect(
        Schema.is(Schema.String)(actual)
          ? actual
          : { ...actual.buckets, amount: actual.amount }
      ).toEqual(bill === null ? "ImpossibleCounts" : bill);
    }
  }
}, Effect.provide(NodeServices.layer));

it.effect.prop(
  "both decoders and exact bills agree with Lean",
  { sample: row },
  ({ sample }) => {
    const [i, r, w, o, f, a, b, c] = sample;

    return compare([
      sample,
      [i + r + w, r, w, o, f, a, b, c],
      [i, i, 1, o, f, a, b, c],
    ]);
  },
  { arbitrary: { runs: 50 } }
);
