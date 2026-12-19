import {
  verifyAuthorityVectors,
  verifyVerdictVectors,
} from "@rat-stack/capability/conformance";
import authority from "@rat-stack/capability/vectors/authority-boundary.v1.json" with { type: "json" };
import verdict from "@rat-stack/capability/vectors/verdict-lattice.v1.json" with { type: "json" };
import { Console, Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { SpockScore, verifySpock } from "./verify-spock.js";
import { VERSION } from "./version.js";

export const ConformanceScorecard = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  version: Schema.String,
  vectors: Schema.Struct({
    authority: Schema.Natural,
    verdict: Schema.Natural,
    total: Schema.Natural,
    passed: Schema.Boolean,
  }),
  spock: SpockScore,
  notChecked: Schema.Array(Schema.String),
  failures: Schema.optional(Schema.Array(Schema.String)),
  passed: Schema.Boolean,
});

const vectors = Effect.try({
  try: () => {
    const a = verifyAuthorityVectors(authority);
    const v = verifyVerdictVectors(verdict);

    return (
      a.total === 858 && a.passed === 858 && v.total === 112 && v.passed === 112
    );
  },
  catch: (cause) => ({ cause }),
}).pipe(Effect.orElseSucceed(() => false));

const summary = (card: typeof ConformanceScorecard.Type) =>
  [
    `ratstack ${card.version} — ${card.passed ? "PASS" : "FAIL"}`,
    `L1 authority (${card.vectors.authority}) and L3 verdicts (${card.vectors.verdict}) — ${card.vectors.passed ? "970/970 passed" : "failed"}`,
    `Spock ${card.spock.status} — ${card.spock.files} files, ${card.spock.modelsPassed} models passed, ${card.spock.modelsFailed} failed, ${card.spock.obligationsProved} obligations proved`,
    ...card.notChecked.map((reason) => `Not checked — ${reason}`),
    ...(card.failures ?? []),
  ].join("\n");

export const verifyCommand = Command.make(
  "verify",
  {
    specs: Flag.String("specs").pipe(
      Flag.optional,
      Flag.withDescription(
        "Search this directory recursively instead of ./spec and ./specs"
      )
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print a JSON scorecard")
    ),
    prove: Flag.Boolean("prove").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Prove safety models with Z3")
    ),
    requireSpock: Flag.Boolean("require-spock").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Fail if requested protocol checks cannot run")
    ),
  },
  ({ specs, json, prove, requireSpock }) =>
    Effect.gen(function* verify() {
      const passed = yield* vectors;
      const { spock, failures, notChecked } = yield* verifySpock(specs, prove);

      if (!passed) {
        failures.push(
          "Portable vectors failed. Check the installed authority and verdict suites."
        );
      }

      if (
        requireSpock &&
        (spock.status === "not-checked" || spock.status === "skipped")
      ) {
        failures.push("Required Spock checks did not complete");
      }

      const card = ConformanceScorecard.make({
        schemaVersion: 1,
        version: VERSION,
        vectors: {
          authority: authority.length,
          verdict: verdict.length,
          total: authority.length + verdict.length,
          passed,
        },
        spock,
        notChecked: [
          ...notChecked,
          "L2 projection equivalence, L4 replay, L5 recovery and L6 isolation need application evidence",
          "L7 single-guard mutations require a target and verification suite",
        ],
        failures: failures.length === 0 ? undefined : failures,
        passed: failures.length === 0,
      });

      yield* Console.log(json ? JSON.stringify(card) : summary(card));

      if (!card.passed) {
        process.exitCode = 1;
      }
    })
).pipe(
  Command.withDescription(
    "Check portable conformance vectors and local Spock protocols"
  )
);
