import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Predicate, Schema, Tracer } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import { base64url } from "jose";

import { GithubIdentity, IdentityRefused } from "../src/index.ts";
import { faultsFor } from "./fixtures/faults.ts";
import { publishedKeys, signToken } from "./fixtures/issuer.ts";
import {
  github,
  githubSettings,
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

it.effect("allows a clock to be five seconds out, either way", () =>
  Effect.gen(function* drift() {
    for (const profile of profiles) {
      for (const changes of [
        { exp: nowSeconds - 4 },
        { nbf: nowSeconds + 5 },
        { iat: nowSeconds + 5 },
      ]) {
        const token = yield* signToken(profile.algorithm, {
          ...profile.claims,
          ...changes,
        });

        const { exit } = yield* attempt(profile, token);

        expect(exit, `${profile.name} ${JSON.stringify(changes)}`).toEqual(
          Exit.succeed(profile.caller)
        );
      }
    }
  })
);

it.effect("grants a reusable workflow only by its exact name", () =>
  Effect.gen(function* reusable() {
    const [grant] = githubSettings.grants;

    const shared =
      "example/tools/.github/workflows/deploy.yml@10040c56a8c0253d69db7c1f26a0d227275512e2";

    const grants = {
      direct: { ...grant, caller: "direct" },
      shared: { ...grant, caller: "shared", jobWorkflowRef: shared },
    };

    const callerOf = Effect.fnUntraced(function* callerOf(
      callers: readonly ("direct" | "shared")[],
      jobWorkflowRef?: string
    ) {
      yield* TestClock.setTime(nowSeconds * 1000);

      const token = yield* signToken("RS256", {
        ...github.claims,
        job_workflow_ref: jobWorkflowRef,
      });

      return yield* GithubIdentity.use((identity) =>
        identity.identify(token)
      ).pipe(
        Effect.map((run) => [run.caller, run.jobWorkflowRef]),
        Effect.catchTag("IdentityRefused", ({ reason }) =>
          Effect.succeed([reason])
        ),
        Effect.provide(
          GithubIdentity.layer(
            {
              ...githubSettings,
              grants: callers.map((caller) => grants[caller]),
            },
            publishedKeys
          )
        )
      );
    });

    const own = grant.workflowRef;
    const stranger = shared.replace("example/", "stranger/");

    expect(yield* callerOf(["direct"])).toEqual(["direct", undefined]);
    expect(yield* callerOf(["direct"], own)).toEqual(["direct", own]);
    expect(yield* callerOf(["direct"], shared)).toEqual(["not-granted"]);

    expect(yield* callerOf(["shared"], shared)).toEqual(["shared", shared]);
    expect(yield* callerOf(["shared"])).toEqual(["not-granted"]);
    expect(yield* callerOf(["shared"], own)).toEqual(["not-granted"]);
    expect(yield* callerOf(["shared"], stranger)).toEqual(["not-granted"]);

    expect(yield* callerOf(["direct", "shared"], own)).toEqual(["direct", own]);
    expect(yield* callerOf(["direct", "shared"], shared)).toEqual([
      "shared",
      shared,
    ]);
    expect(yield* callerOf(["direct", "shared"], stranger)).toEqual([
      "not-granted",
    ]);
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
