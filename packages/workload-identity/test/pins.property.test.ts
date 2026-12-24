import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import type { JWTPayload } from "jose";

import {
  authorizeGithub,
  authorizeVercel,
  GithubIdentity,
  IdentityRefused,
  SupabaseIdentity,
  VercelIdentity,
} from "../src/index.ts";
import type { IssuerKeysUnavailable } from "../src/index.ts";
import { publishedKeys, signToken } from "./fixtures/issuer.ts";
import {
  github,
  githubSettings,
  nowSeconds,
  supabaseElliptic,
  supabaseSettings,
  vercel,
  vercelSettings,
} from "./fixtures/profiles.ts";

const Id = Schema.Int.check(
  Schema.isBetween({ maximum: 999_999_999, minimum: 10 })
);

const Slug = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{1,7}$/u));

const GithubEvent = Schema.Literals(["push", "workflow_dispatch"]);

const nearMisses = (value: string, neighbour: string) => [
  `${value}1`,
  value.slice(0, -1),
  "",
  "*",
  `${value.slice(0, -1)}*`,
  value.toUpperCase() === value ? ` ${value}` : value.toUpperCase(),
  neighbour,
];

const missesOf = (
  pins: readonly (readonly [claim: string, value: string, neighbour: string])[]
) =>
  pins.flatMap(([claim, value, neighbour]) =>
    nearMisses(value, neighbour).map((changed) => ({ claim, value: changed }))
  );

const refusedEvents = [
  "",
  "*",
  "dynamic",
  "issue_comment",
  "pull_request",
  "pull_request_target",
  "schedule",
  "workflow_run",
].map((value) => ({ claim: "event_name", value }));

const Pick = Schema.Int.check(Schema.isBetween({ maximum: 9999, minimum: 0 }));

const pickOne = <A>(items: readonly A[], pick: number) =>
  items.slice(pick % items.length).slice(0, 1);

const expectRefused = Effect.fnUntraced(function* expectRefused<A>(
  outcome: Effect.Effect<A, IdentityRefused | IssuerKeysUnavailable>,
  claim: string,
  value: string
) {
  const exit = yield* Effect.exit(outcome);

  expect(
    Exit.isFailure(exit) ? Cause.squash(exit.cause) : "accepted",
    `${claim} = ${JSON.stringify(value)}`
  ).toBeInstanceOf(IdentityRefused);
});

const account = (seed: number) =>
  `00000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;

const atNow = TestClock.setTime(nowSeconds * 1000);

it.effect.prop(
  "GitHub: the exact grant passes and changing any one pinned claim refuses",
  {
    facts: Arbitrary.schema(
      Schema.Struct({
        branch: Slug,
        environment: Slug,
        event: GithubEvent,
        file: Slug,
        ownerId: Id,
        repositoryId: Id,
      })
    ),
    pick: Pick,
  },
  ({ facts, pick }) => {
    const ref = `refs/heads/${facts.branch}`;

    const chosen = {
      caller: "chosen",
      environment: facts.environment,
      eventNames: [facts.event],
      ref,
      repositoryId: String(facts.repositoryId),
      repositoryOwnerId: String(facts.ownerId),
      workflowRef: `example/shop/.github/workflows/${facts.file}.yml@${ref}`,
    } as const;

    const neighbour = {
      caller: "neighbour",
      environment: `${chosen.environment}-next`,
      eventNames: [facts.event],
      ref: `${chosen.ref}-next`,
      repositoryId: `${chosen.repositoryId}7`,
      repositoryOwnerId: `${chosen.repositoryOwnerId}7`,
      workflowRef: `${chosen.workflowRef}-next`,
    } as const;

    const grants = [neighbour, chosen];

    const claims = {
      environment: chosen.environment,
      event_name: facts.event,
      jti: "synthetic-token-id",
      ref: chosen.ref,
      repository_id: chosen.repositoryId,
      repository_owner_id: chosen.repositoryOwnerId,
      run_attempt: "2",
      run_id: "9100200300",
      workflow_ref: chosen.workflowRef,
    };

    const run = {
      caller: "chosen",
      jti: "synthetic-token-id",
      runAttempt: "2",
      runId: "9100200300",
    };

    const misses = [
      ...missesOf([
        ["environment", chosen.environment, neighbour.environment],
        ["ref", chosen.ref, neighbour.ref],
        ["repository_id", chosen.repositoryId, neighbour.repositoryId],
        [
          "repository_owner_id",
          chosen.repositoryOwnerId,
          neighbour.repositoryOwnerId,
        ],
        ["workflow_ref", chosen.workflowRef, neighbour.workflowRef],
      ]),
      ...refusedEvents,
      {
        claim: "event_name",
        value: facts.event === "push" ? "workflow_dispatch" : "push",
      },
    ];

    return Effect.gen(function* githubPins() {
      expect(authorizeGithub(claims, grants)).toEqual(Option.some(run));

      for (const { claim, value } of misses) {
        expect(
          authorizeGithub({ ...claims, [claim]: value }, grants),
          `${claim} = ${JSON.stringify(value)}`
        ).toEqual(Option.none());
      }

      yield* atNow;
      const identity = yield* GithubIdentity;

      const present = (changes: JWTPayload) =>
        signToken("RS256", { ...github.claims, ...claims, ...changes }).pipe(
          Effect.flatMap(identity.identify)
        );

      expect(yield* present({})).toEqual(run);

      for (const { claim, value } of pickOne(misses, pick)) {
        yield* expectRefused(present({ [claim]: value }), claim, value);
      }
    }).pipe(
      Effect.provide(
        GithubIdentity.layer({ ...githubSettings, grants }, publishedKeys)
      )
    );
  }
);

it.effect.prop(
  "Vercel: the exact grant passes and changing any one pinned claim refuses",
  {
    facts: Arbitrary.schema(
      Schema.Struct({
        environment: Schema.Union([Schema.Literal("production"), Slug]),
        owner: Slug,
        project: Slug,
      })
    ),
    pick: Pick,
  },
  ({ facts, pick }) => {
    const chosen = {
      caller: "chosen",
      environment: facts.environment,
      ownerId: `team_${facts.owner}`,
      projectId: `prj_${facts.project}`,
    };

    const { environment: _environment, ...withoutEnvironment } = chosen;

    const neighbour = {
      caller: "neighbour",
      environment: `${chosen.environment}-next`,
      ownerId: `${chosen.ownerId}7`,
      projectId: `${chosen.projectId}7`,
    };

    const claims = {
      environment: chosen.environment,
      owner_id: chosen.ownerId,
      project_id: chosen.projectId,
    };

    const misses = missesOf([
      ["environment", chosen.environment, neighbour.environment],
      ["owner_id", chosen.ownerId, neighbour.ownerId],
      ["project_id", chosen.projectId, neighbour.projectId],
    ]);

    return Effect.gen(function* vercelPins() {
      const grants = [neighbour, chosen];
      expect(authorizeVercel(claims, grants)).toEqual(Option.some(chosen));

      for (const { claim, value } of misses) {
        expect(
          authorizeVercel({ ...claims, [claim]: value }, grants),
          `${claim} = ${JSON.stringify(value)}`
        ).toEqual(Option.none());
      }

      yield* atNow;
      const identity = yield* VercelIdentity;

      const present = (changes: JWTPayload) =>
        signToken("RS256", { ...vercel.claims, ...claims, ...changes }).pipe(
          Effect.flatMap(identity.identify)
        );

      expect(yield* present({})).toEqual(chosen);

      for (const { claim, value } of pickOne(misses, pick)) {
        yield* expectRefused(present({ [claim]: value }), claim, value);
      }
    }).pipe(
      Effect.provide(
        VercelIdentity.layer(
          {
            ...vercelSettings,
            grants: [
              neighbour,
              facts.environment === "production" ? withoutEnvironment : chosen,
            ],
          },
          publishedKeys
        )
      )
    );
  }
);

const pinnedClaims = (claims: JWTPayload, names: readonly string[]) =>
  missesOf(
    names.map((name) => {
      const value = String(claims[name]);

      return [name, value, `${value}7`];
    })
  );

it.effect("every near miss of one fixed grant is refused once signed", () =>
  Effect.gen(function* signedSweep() {
    yield* atNow;

    for (const { misses, profile } of [
      {
        misses: [
          ...pinnedClaims(github.claims, [
            "environment",
            "ref",
            "repository_id",
            "repository_owner_id",
            "workflow_ref",
          ]),
          ...refusedEvents,
        ],
        profile: github,
      },
      {
        misses: pinnedClaims(vercel.claims, [
          "environment",
          "owner_id",
          "project_id",
        ]),
        profile: vercel,
      },
    ]) {
      for (const { claim, value } of misses) {
        const token = yield* signToken(profile.algorithm, {
          ...profile.claims,
          [claim]: value,
        });

        yield* expectRefused(profile.identify(token), claim, value);
      }
    }
  })
);

it.effect.prop(
  "Supabase: only a listed account passes, whichever client asks",
  {
    facts: Arbitrary.schema(
      Schema.Struct({ clientId: Slug, first: Id, second: Id })
    ),
  },
  ({ facts }) => {
    const accountIds = [account(facts.first)];

    return Effect.gen(function* supabasePins() {
      yield* atNow;
      const identity = yield* SupabaseIdentity;

      const present = (changes: JWTPayload) =>
        signToken("ES256", {
          ...supabaseElliptic.claims,
          client_id: facts.clientId,
          sub: account(facts.first),
          ...changes,
        }).pipe(Effect.flatMap(identity.identify));

      expect(yield* present({})).toEqual({
        accountId: account(facts.first),
        clientId: facts.clientId,
      });

      for (const changed of nearMisses(
        account(facts.first),
        account(facts.first + facts.second)
      )) {
        yield* expectRefused(present({ sub: changed }), "sub", changed);
      }
    }).pipe(
      Effect.provide(
        SupabaseIdentity.layer(
          { ...supabaseSettings, accountIds },
          publishedKeys
        )
      )
    );
  }
);
