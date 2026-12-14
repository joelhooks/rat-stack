import { expect, it } from "@effect/vitest";
import { gateOutcome } from "@rat-stack/check-harness";
import type { Verdict } from "@rat-stack/check-harness";
import { Clock, Effect, Schema } from "effect";

import { settledContentVersionCheck } from "../src/checks.js";
import { runOnActorClock } from "./actor-clock.js";

const Miss = Schema.Literals(["mismatch", "http-status", "header-missing"]);

const maximumAttempts = 6;

const settledAs = {
  "header-missing": {
    control: 0,
    exitCode: 3,
    outcome: "errored",
    reason: "content-version-header-missing",
    status: "hold",
  },
  "http-status": {
    control: 1,
    exitCode: 2,
    outcome: "failed",
    reason: "content-version-http-status",
    status: "red",
  },
  match: {
    control: 1,
    exitCode: 0,
    outcome: "passed",
    reason: "content-version-confirmed",
    status: "green",
  },
  mismatch: {
    control: 1,
    exitCode: 2,
    outcome: "failed",
    reason: "content-version-mismatch",
    status: "red",
  },
} as const;

const observed = (
  miss: typeof Miss.Type | "match",
  observedAt: number
): Verdict => ({
  check: "content-version:/",
  counts: { observed: 1 },
  observedAt,
  ...settledAs[miss],
});

const propagationModel = (misses: readonly (typeof Miss.Type)[]) => {
  const settlesAt = misses.indexOf("header-missing");
  const terminal = settlesAt === -1 ? misses.length : settlesAt;
  const attempts = Math.min(terminal + 1, maximumAttempts);
  const last = misses[attempts - 1] ?? "match";

  return {
    attempts,
    outcome: settledAs[last].outcome,
  };
};

it.effect.prop(
  "content histories retry a mismatch or a failed status until the bounded deadline, hold at once on a missing identity header, and converge when a match arrives in time",
  {
    misses: Schema.Array(Miss).check(Schema.isMaxLength(8)),
  },
  ({ misses }) =>
    Effect.gen(function* model() {
      const observations: number[] = [];

      const work = Effect.gen(function* observe() {
        const observedAt = yield* Clock.currentTimeMillis;
        const miss = misses[observations.length] ?? "match";
        observations.push(observedAt);

        return observed(miss, observedAt);
      });

      const verdict = yield* runOnActorClock(
        settledContentVersionCheck(work, {
          deadlineMs: 50,
          initialDelayMs: 10,
          maximumDelayMs: 10,
        }),
        100
      );

      const expected = propagationModel(misses);

      expect(verdict.outcome).toBe(expected.outcome);
      expect(observations).toHaveLength(expected.attempts);
      expect(verdict.counts.attempts).toBe(expected.attempts);
      expect(verdict.counts.failedAttempts).toBe(
        expected.attempts - (gateOutcome(verdict) === "pass" ? 1 : 0)
      );
      expect(
        verdict.provenance?.filter((row) =>
          row.id.startsWith("content-attempt:")
        )
      ).toHaveLength(expected.attempts);
      expect(observations.at(-1)).toBeLessThanOrEqual(50);
    }),
  { arbitrary: { runs: 150 } }
);
