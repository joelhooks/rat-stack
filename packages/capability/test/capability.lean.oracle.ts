import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { runChild } from "../scripts/run-child.ts";
import {
  AuthorityVectors,
  AuthorityVerdict,
  evaluateAuthority,
} from "../src/authority-matrix.js";
import {
  evaluateAuthorityPure,
  evaluateVerdictVector,
} from "../src/conformance.js";
import authority from "../vectors/authority-boundary.v1.json" with { type: "json" };
import verdicts from "../vectors/verdict-lattice.v1.json" with { type: "json" };

const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      authority: Schema.Array(AuthorityVerdict),
      verdict: Schema.Array(
        Schema.Union([
          Schema.Literals([
            "pass",
            "fail",
            "unknown",
            "retired",
            "complete",
            "partial",
            "empty",
          ]),
          Schema.Boolean,
        ])
      ),
    })
  )
);

const oracle = Effect.fnUntraced(function* oracle() {
  const cases = yield* Schema.decodeUnknownEffect(AuthorityVectors)(authority);

  const input = JSON.stringify({
    version: 1,
    authority: cases.map((v) => v.input),
    verdict: verdicts.map((v) => v.input),
  });

  const output = yield* runChild(
    ChildProcess.make(
      `${import.meta.dirname}/../formal/.lake/build/bin/capability-oracle`,
      [],
      { stdin: Stream.succeed(input).pipe(Stream.encodeText) }
    )
  );

  const response = yield* decode(output);
  expect(response.authority).toHaveLength(cases.length);
  expect(response.verdict).toHaveLength(verdicts.length);

  return { cases, response };
}, Effect.provide(NodeServices.layer));

const compare = Effect.fnUntraced(function* compare(mutate: boolean) {
  const { cases, response } = yield* oracle();
  const mismatches = [];

  for (const [i, { id, input, expected }] of cases.entries()) {
    const lean = response.authority[i];
    const reference = evaluateAuthority(input);
    const pure = evaluateAuthorityPure(input);

    if (lean !== expected || lean !== reference || lean !== pure) {
      mismatches.push({ id, lean, expected, reference, pure });
    }
  }

  for (const [i, { id, input, expected }] of verdicts.entries()) {
    const lean = response.verdict[i];

    const actual =
      mutate && input.op === "forged" ? "pass" : evaluateVerdictVector(input);

    if (lean !== expected || lean !== actual) {
      mismatches.push({ id, lean, expected, actual });
    }
  }

  return mismatches;
});

it.effect(
  "Lean agrees with all 858 authority and 112 verdict cases and TypeScript",
  () =>
    Effect.gen(function* agreement() {
      expect(yield* compare(false)).toEqual([]);
    })
);

it.effect("detects a gate that accepts a forged pass", () =>
  Effect.gen(function* mutant() {
    expect(yield* compare(true)).toEqual([
      {
        id: "forged/literal",
        lean: "unknown",
        expected: "unknown",
        actual: "pass",
      },
    ]);
  })
);
