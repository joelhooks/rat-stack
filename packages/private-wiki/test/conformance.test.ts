import { expect, it } from "@effect/vitest";
import { Effect, Layer, Predicate, Schema } from "effect";

import { AccessGateVectors, runAccessGateVectors } from "../src/conformance.js";
import { AccessGate, GateDecision } from "../src/gate.js";
import vectors from "../vectors/access-gate.v1.json" with { type: "json" };

const decodeVectors = Schema.decodeUnknownEffect(AccessGateVectors, {
  onExcessProperty: "error",
});

const failing = (
  results: readonly {
    readonly id: string;
    readonly failures: readonly string[];
  }[]
) => results.filter(({ failures }) => failures.length > 0);

it.effect("the passphrase gate passes every published access vector", () =>
  Effect.gen(function* gateConformance() {
    const suite = yield* decodeVectors(vectors);

    const results = yield* runAccessGateVectors(
      suite,
      AccessGate.fromPassphrase
    );

    expect(results.map(({ id }) => id)).toEqual(
      suite.cases.map(({ id }) => id)
    );
    expect(failing(results)).toEqual([]);
  })
);

it.effect("names every vector broken by a gate that trusts any cookie", () =>
  Effect.gen(function* trustingGate() {
    const suite = yield* decodeVectors(vectors);

    const results = yield* runAccessGateVectors(suite, (options) =>
      Layer.effect(
        AccessGate,
        Effect.gen(function* trustCookies() {
          const gate = yield* AccessGate;

          return AccessGate.of({
            ...gate,
            check: Effect.fnUntraced(function* check(request) {
              return request.headers.has("cookie")
                ? GateDecision.Allowed({ via: "cookie" })
                : yield* gate.check(request);
            }),
          });
        })
      ).pipe(Layer.provide(AccessGate.fromPassphrase(options)))
    );

    const refusedCookies = suite.cases.flatMap(({ id, input, expect: want }) =>
      Predicate.isTagged(want, "Challenge") &&
      (Predicate.isTagged(input.credential, "Session") ||
        Predicate.isTagged(input.credential, "RawCookie"))
        ? [id]
        : []
    );

    expect(refusedCookies.length).toBeGreaterThan(5);
    expect(failing(results).map(({ id }) => id)).toEqual(refusedCookies);
  })
);
