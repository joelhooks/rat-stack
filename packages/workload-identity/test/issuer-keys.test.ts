import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

import {
  githubKeys,
  IdentityRefused,
  IssuerKeysUnavailable,
  supabaseKeys,
  vercelKeys,
} from "../src/index.ts";
import { publicKeySet, signToken } from "./fixtures/issuer.ts";
import {
  github,
  nowSeconds,
  supabaseElliptic,
  vercel,
} from "./fixtures/profiles.ts";
import type { ProfileCase } from "./fixtures/profiles.ts";

const upstreamText = "synthetic-upstream-detail";

const issuers: readonly {
  readonly keys: (fetchKeys: FetchImplementation) => JWTVerifyGetKey;
  readonly profile: ProfileCase;
  readonly url: string;
}[] = [
  {
    keys: githubKeys,
    profile: github,
    url: "https://token.actions.githubusercontent.com/.well-known/jwks",
  },
  {
    keys: (fetchKeys) => vercelKeys("synthetic-team", fetchKeys),
    profile: vercel,
    url: "https://oidc.vercel.com/synthetic-team/.well-known/jwks",
  },
  {
    keys: (fetchKeys) => supabaseKeys("syntheticprojectref", fetchKeys),
    profile: supabaseElliptic,
    url: "https://syntheticprojectref.supabase.co/auth/v1/.well-known/jwks.json",
  },
];

const outages: readonly {
  readonly name: string;
  readonly reason: IssuerKeysUnavailable["reason"];
  readonly reply: FetchImplementation;
}[] = [
  {
    name: "a refused connection",
    reason: "unreachable",
    reply: () => Promise.reject(new TypeError(upstreamText)),
  },
  {
    name: "a slow issuer",
    reason: "timeout",
    reply: () => Promise.reject(new DOMException(upstreamText, "TimeoutError")),
  },
  {
    name: "a server error",
    reason: "unreachable",
    reply: () => Promise.resolve(new Response(upstreamText, { status: 500 })),
  },
  {
    name: "a redirect",
    reason: "unreachable",
    reply: () =>
      Promise.resolve(
        new Response(null, {
          headers: { location: `https://${upstreamText}.example` },
          status: 302,
        })
      ),
  },
  {
    name: "a page that is not JSON",
    reason: "unreachable",
    reply: () => Promise.resolve(new Response(upstreamText)),
  },
  {
    name: "JSON that is not a key set",
    reason: "unusable",
    reply: () => Promise.resolve(Response.json({ error: upstreamText })),
  },
];

for (const { keys, profile, url } of issuers) {
  describe(profile.name, () => {
    it.effect("reads the issuer's published key address", () =>
      Effect.gen(function* published() {
        yield* TestClock.setTime(nowSeconds * 1000);
        const asked: string[] = [];

        const issuer = keys((address) => {
          asked.push(address);

          return Promise.resolve(Response.json(publicKeySet));
        });

        const token = yield* signToken(profile.algorithm, profile.claims);

        expect(yield* profile.identify(token, issuer)).toEqual(profile.caller);
        expect(asked).toEqual([url]);

        const unknown = yield* signToken(
          profile.algorithm,
          profile.claims,
          "never-published"
        );

        expect(yield* Effect.flip(profile.identify(unknown, issuer))).toEqual(
          new IdentityRefused({ reason: "unknown-key", stage: "token" })
        );
      })
    );

    for (const { name, reason, reply } of outages) {
      it.effect(`answers "keys unavailable" for ${name}`, () =>
        Effect.gen(function* outage() {
          yield* TestClock.setTime(nowSeconds * 1000);
          const token = yield* signToken(profile.algorithm, profile.claims);

          const exit = yield* Effect.exit(profile.identify(token, keys(reply)));

          expect(
            Exit.isFailure(exit) ? Cause.squash(exit.cause) : "accepted"
          ).toEqual(new IssuerKeysUnavailable({ reason, stage: "keys" }));

          expect(
            Exit.isFailure(exit) ? Cause.pretty(exit.cause) : upstreamText
          ).not.toContain(upstreamText);
        })
      );
    }
  });
}
