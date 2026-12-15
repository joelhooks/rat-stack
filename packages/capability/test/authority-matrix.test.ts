import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import {
  SurfaceKind,
  evaluateAuthority,
  verifyAuthorityPdp,
} from "../src/authority-matrix.js";
import type { AuthorityPdp } from "../src/authority-matrix.js";
import vectors from "../vectors/authority-boundary.v1.json" with { type: "json" };

it.effect("matches every portable authority case", () =>
  Effect.gen(function* conformance() {
    const report = yield* verifyAuthorityPdp(evaluateAuthority, vectors);
    expect(report.mismatches).toEqual([]);
    expect(report.passed).toBe(vectors.length);
  })
);

const stale: AuthorityPdp = (input) =>
  Effect.succeed(
    input.revocationEpoch === input.currentRevocationEpoch
      ? evaluateAuthority(input)
      : "allow"
  );

it.effect(
  "identifies every stale epoch accepted by a broken Effect adapter",
  () =>
    Effect.gen(function* detectStale() {
      const report = yield* verifyAuthorityPdp(stale, vectors);
      expect(report.mismatches).toEqual([
        {
          id: "state/stale-epoch",
          actual: "allow",
          expected: "deny:unknown-fail-closed",
        },
        {
          id: "state/revocation-before-denial",
          actual: "allow",
          expected: "deny:unknown-fail-closed",
        },
      ]);
      expect(report.passed).toBe(vectors.length - 2);
    })
);

it.prop(
  "no invocation grants can authorize policy changes",
  {
    surface: SurfaceKind,
    grantRevision: Schema.Natural,
    revocationEpoch: Schema.Natural,
    resourceGrant: Schema.Array(
      Schema.Literals([
        "read",
        "write-post",
        "claim",
        "inbox-read",
        "inbox-deliver",
      ])
    ),
  },
  ({ surface, grantRevision, revocationEpoch, resourceGrant }) => {
    for (const action of ["grant-mutate", "policy-admin"] as const) {
      expect(
        evaluateAuthority({
          surface,
          action,
          role: "owner",
          via: "session",
          resource: "org-policy",
          stateStatus: "known",
          grantRevision,
          currentGrantRevision: grantRevision,
          revocationEpoch,
          currentRevocationEpoch: revocationEpoch,
          resourceGrant,
        })
      ).toBe("deny:forbidden");
    }
  }
);
