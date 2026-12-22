import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Match, Schema } from "effect";

import {
  AdmissionLedger,
  memoryAdmissionLedgerLayer,
} from "../src/admission.js";
import type { AdmissionLedgerService } from "../src/admission.js";
import { JudgeRouteVectors, runJudgeRouteVectors } from "../src/conformance.js";
import { sqliteAdmissionLedgerLayer } from "../src/node.js";
import { makeJudgeRouter } from "../src/router.js";
import { DEFAULT_JEV_MODEL } from "../src/schema.js";
import type { AdmissionKey } from "../src/schema.js";
import vectors from "../vectors/route.v1.json" with { type: "json" };
import { syntheticAudit } from "./fixture.js";

const decodeVectors = Schema.decodeUnknownEffect(JudgeRouteVectors, {
  onExcessProperty: "error",
});

const openLedger = <E, R>(layer: Layer.Layer<AdmissionLedger, E, R>) =>
  Layer.build(layer).pipe(
    Effect.map((services) => ({
      ledger: Context.get(services, AdmissionLedger),
      makeRouter: makeJudgeRouter,
    }))
  );

const openMemory = () => openLedger(memoryAdmissionLedgerLayer);

const failing = (
  results: readonly {
    readonly id: string;
    readonly failures: readonly string[];
  }[]
) => results.filter(({ failures }) => failures.length > 0);

const withoutModel = <Input extends { readonly key: AdmissionKey }>(
  input: Input
) => ({
  ...input,
  key: { ...input.key, model: DEFAULT_JEV_MODEL },
});

it.layer(NodeServices.layer)("route conformance", (test) => {
  test.effect("the memory ledger passes every published route vector", () =>
    Effect.gen(function* memoryConformance() {
      const suite = yield* decodeVectors(vectors);
      const results = yield* runJudgeRouteVectors(suite, openMemory);

      expect(results.map(({ id }) => id)).toEqual(
        suite.cases.map(({ id }) => id)
      );
      expect(failing(results)).toEqual([]);
    })
  );

  test.effect("the SQLite ledger passes every published route vector", () =>
    Effect.gen(function* sqliteConformance() {
      const suite = yield* decodeVectors(vectors);

      const results = yield* runJudgeRouteVectors(suite, () =>
        openLedger(sqliteAdmissionLedgerLayer({ path: ":memory:" }))
      );

      expect(failing(results)).toEqual([]);
    })
  );

  test.effect(
    "names the vectors broken by a ledger that ignores the cap and records failures as completed",
    () =>
      Effect.gen(function* faultyLedger() {
        const suite = yield* decodeVectors(vectors);

        const results = yield* runJudgeRouteVectors(
          suite,
          Effect.fnUntraced(function* openFaulty() {
            const { ledger, makeRouter } = yield* openMemory();

            const faulty = AdmissionLedger.of({
              ...ledger,
              claim: Effect.fnUntraced(function* claim(input) {
                return yield* ledger.claim({ ...input, maxPairsPerPass: 1000 });
              }),
              fail: Effect.fnUntraced(function* fail({ key, requestIds }) {
                return yield* ledger.complete({
                  key,
                  outcome: syntheticAudit("escalate", "wait"),
                  requestIds,
                });
              }),
            });

            return { ledger: faulty, makeRouter };
          })
        );

        expect(failing(results).map(({ id }) => id)).toEqual([
          "rate-limit-is-terminal-for-the-same-identity",
          "outage-on-the-second-lane-is-terminal",
          "pass-cap-defers-and-a-later-pass-can-claim",
          "zero-cap-never-calls-the-judge",
        ]);
      })
  );

  test.effect(
    "names the vectors broken by a ledger that forgets the judge's answer or its model",
    () =>
      Effect.gen(function* forgetfulLedgers() {
        const suite = yield* decodeVectors(vectors);

        const brokenBy = (
          weaken: (ledger: AdmissionLedgerService) => AdmissionLedgerService
        ) =>
          runJudgeRouteVectors(suite, () =>
            openMemory().pipe(
              Effect.map(({ ledger, makeRouter }) => ({
                ledger: weaken(ledger),
                makeRouter,
              }))
            )
          ).pipe(Effect.map((results) => failing(results).map(({ id }) => id)));

        const forgetsAnswer = yield* brokenBy((ledger) =>
          AdmissionLedger.of({
            ...ledger,
            claim: Effect.fnUntraced(function* claim(input) {
              return yield* ledger.claim(input).pipe(
                Effect.map((result) =>
                  Match.valueTags(result, {
                    AlreadyCompleted: ({ _tag, record }) => ({
                      _tag,
                      record: { ...record, outcome: null },
                    }),
                    AlreadyFailed: (other) => other,
                    AlreadyPending: (other) => other,
                    Claimed: (other) => other,
                    Deferred: (other) => other,
                  })
                )
              );
            }),
          })
        );

        const forgetsModel = yield* brokenBy((ledger) =>
          AdmissionLedger.of({
            ...ledger,
            claim: Effect.fnUntraced(function* claim(input) {
              return yield* ledger.claim(withoutModel(input));
            }),
            complete: Effect.fnUntraced(function* complete(input) {
              return yield* ledger.complete(withoutModel(input));
            }),
          })
        );

        expect(forgetsAnswer).toEqual([
          "completed-identity-is-never-paid-for-twice",
        ]);
        expect(forgetsModel).toEqual([
          "each-identity-field-separates-admissions",
        ]);
      })
  );
});
