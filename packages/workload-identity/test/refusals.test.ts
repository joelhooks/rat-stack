import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Predicate, Schema, Tracer } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import { base64url } from "jose";

import { IdentityRefused } from "../src/index.ts";
import { faultsFor } from "./fixtures/faults.ts";
import { signToken } from "./fixtures/issuer.ts";
import {
  github,
  nowSeconds,
  profiles,
  supabaseElliptic,
  vercel,
} from "./fixtures/profiles.ts";
import type { ProfileCase } from "./fixtures/profiles.ts";

const recordSpans = () => {
  const spans: Tracer.NativeSpan[] = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  return { spans, tracer };
};

const outcomeOf = (span: Tracer.NativeSpan) =>
  Predicate.isTagged(span.status, "Ended") ? span.status.exit._tag : "Open";

const attempt = Effect.fnUntraced(function* attempt(
  { identify }: ProfileCase,
  token: string
) {
  const { spans, tracer } = recordSpans();
  yield* TestClock.setTime(nowSeconds * 1000);

  const exit = yield* identify(token).pipe(
    Effect.exit,
    Effect.provideService(Tracer.Tracer, tracer)
  );

  return {
    exit,
    refusal: Exit.isFailure(exit) ? Cause.squash(exit.cause) : "accepted",
    spans,
  };
});

for (const profile of profiles) {
  describe(profile.name, () => {
    it.effect("names the granted caller and records a clean span", () =>
      Effect.gen(function* granted() {
        const token = yield* signToken(profile.algorithm, profile.claims);
        const { exit, spans } = yield* attempt(profile, token);

        expect(exit).toEqual(Exit.succeed(profile.caller));

        expect(
          spans.map((span) => [
            span.name,
            outcomeOf(span),
            Object.fromEntries(span.attributes),
          ])
        ).toEqual([[profile.span, "Success", {}]]);
      })
    );

    for (const fault of faultsFor(profile)) {
      it.effect(`refuses ${fault.name} without repeating the token`, () =>
        Effect.gen(function* refused() {
          const token = yield* fault.token;
          const { exit, refusal, spans } = yield* attempt(profile, token);

          expect(refusal).toEqual(
            new IdentityRefused({ reason: fault.reason, stage: fault.stage })
          );

          expect(
            spans.map((span) => [
              span.name,
              outcomeOf(span),
              Object.fromEntries(span.attributes),
            ])
          ).toEqual([
            [
              profile.span,
              "Failure",
              {
                "identity.reason": fault.reason,
                "identity.stage": fault.stage,
              },
            ],
          ]);

          const said = [
            Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "",
            JSON.stringify(exit),
            ...spans.map((span) => JSON.stringify([...span.attributes])),
          ].join("\n");

          const secrets = [
            token,
            ...token.split("."),
            ...Object.values(profile.claims).filter(Predicate.isString),
          ].filter((text) => text.length > 3);

          expect(secrets.filter((text) => said.includes(text))).toEqual([]);
        })
      );
    }
  });
}

it.effect("accepts a GitHub token that is exactly ten minutes old", () =>
  Effect.gen(function* tenMinutes() {
    const token = yield* signToken("RS256", {
      ...github.claims,
      iat: nowSeconds - 600,
    });

    const { exit } = yield* attempt(github, token);
    expect(exit).toEqual(Exit.succeed(github.caller));
  })
);

it.effect("accepts Vercel and Supabase tokens for their whole lives", () =>
  Effect.gen(function* wholeLife() {
    for (const profile of [vercel, supabaseElliptic]) {
      const token = yield* signToken(profile.algorithm, {
        ...profile.claims,
        exp: nowSeconds + 1,
        iat: nowSeconds - 7199,
      });

      const { exit } = yield* attempt(profile, token);
      expect(exit).toEqual(Exit.succeed(profile.caller));
    }
  })
);

const encodeSegment = (text: string) => base64url.encode(text);

it.effect.prop(
  "refuses hostile text instead of blaming the issuer's keys",
  {
    header: Arbitrary.schema(
      Schema.Struct({
        alg: Schema.Union([
          Schema.String,
          Schema.Literals(["ES256", "HS256", "none", "RS256"]),
        ]),
        kid: Schema.Union([
          Schema.String,
          Schema.Literals(["published-ES256", "published-RS256"]),
        ]),
      })
    ),
    raw: Schema.String,
  },
  ({ header, raw }) =>
    Effect.gen(function* hostile() {
      for (const profile of profiles) {
        for (const token of [
          raw,
          [
            encodeSegment(JSON.stringify(header)),
            encodeSegment(JSON.stringify(profile.claims)),
            encodeSegment(raw),
          ].join("."),
          [encodeSegment(raw), encodeSegment(raw), encodeSegment(raw)].join(
            "."
          ),
        ]) {
          const { refusal } = yield* attempt(profile, token);

          expect(refusal).toBeInstanceOf(IdentityRefused);
          expect(refusal).toHaveProperty("stage", "token");
        }
      }
    })
);
