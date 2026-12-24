import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import type { JWTPayload } from "jose";

import {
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
  },
  ({ facts }) =>
    Effect.gen(function* githubPins() {
      yield* atNow;
      const ref = `refs/heads/${facts.branch}`;

      const grant = {
        caller: "chosen",
        environment: facts.environment,
        eventNames: [facts.event],
        ref,
        repositoryId: String(facts.repositoryId),
        repositoryOwnerId: String(facts.ownerId),
        workflowRef: `example/shop/.github/workflows/${facts.file}.yml@${ref}`,
      } as const;

      const neighbour = {
        ...grant,
        caller: "neighbour",
        environment: `${grant.environment}-next`,
        ref: `${grant.ref}-next`,
        repositoryId: `${grant.repositoryId}7`,
        repositoryOwnerId: `${grant.repositoryOwnerId}7`,
        workflowRef: `${grant.workflowRef}-next`,
      } as const;

      const claims: JWTPayload = {
        ...github.claims,
        environment: grant.environment,
        event_name: facts.event,
        ref: grant.ref,
        repository_id: grant.repositoryId,
        repository_owner_id: grant.repositoryOwnerId,
        workflow_ref: grant.workflowRef,
      };

      const identity = yield* GithubIdentity;

      const present = (changes: JWTPayload) =>
        signToken("RS256", { ...claims, ...changes }).pipe(
          Effect.flatMap(identity.identify)
        );

      expect(yield* present({})).toEqual({
        ...github.caller,
        caller: "chosen",
      });

      for (const [claim, value, next] of [
        ["environment", grant.environment, neighbour.environment],
        ["ref", grant.ref, neighbour.ref],
        ["repository_id", grant.repositoryId, neighbour.repositoryId],
        [
          "repository_owner_id",
          grant.repositoryOwnerId,
          neighbour.repositoryOwnerId,
        ],
        ["workflow_ref", grant.workflowRef, neighbour.workflowRef],
      ] as const) {
        for (const changed of nearMisses(value, next)) {
          yield* expectRefused(present({ [claim]: changed }), claim, changed);
        }
      }

      for (const event of [
        "",
        "*",
        "dynamic",
        "issue_comment",
        "pull_request",
        "pull_request_target",
        "schedule",
        "workflow_run",
        facts.event === "push" ? "workflow_dispatch" : "push",
      ]) {
        yield* expectRefused(
          present({ event_name: event }),
          "event_name",
          event
        );
      }
    }).pipe(
      Effect.provide(
        GithubIdentity.layer(
          {
            ...githubSettings,
            grants: [
              {
                caller: "neighbour",
                environment: `${facts.environment}-next`,
                eventNames: [facts.event],
                ref: `refs/heads/${facts.branch}-next`,
                repositoryId: `${facts.repositoryId}7`,
                repositoryOwnerId: `${facts.ownerId}7`,
                workflowRef: `example/shop/.github/workflows/${facts.file}.yml@refs/heads/${facts.branch}-next`,
              },
              {
                caller: "chosen",
                environment: facts.environment,
                eventNames: [facts.event],
                ref: `refs/heads/${facts.branch}`,
                repositoryId: String(facts.repositoryId),
                repositoryOwnerId: String(facts.ownerId),
                workflowRef: `example/shop/.github/workflows/${facts.file}.yml@refs/heads/${facts.branch}`,
              },
            ],
          },
          publishedKeys
        )
      )
    )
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
  },
  ({ facts }) => {
    const ownerId = `team_${facts.owner}`;
    const projectId = `prj_${facts.project}`;

    const pins =
      facts.environment === "production"
        ? { ownerId, projectId }
        : { environment: facts.environment, ownerId, projectId };

    const neighbour = {
      environment: `${facts.environment}-next`,
      ownerId: `${ownerId}7`,
      projectId: `${projectId}7`,
    };

    return Effect.gen(function* vercelPins() {
      yield* atNow;
      const identity = yield* VercelIdentity;

      const present = (changes: JWTPayload) =>
        signToken("RS256", {
          ...vercel.claims,
          environment: facts.environment,
          owner_id: ownerId,
          project_id: projectId,
          ...changes,
        }).pipe(Effect.flatMap(identity.identify));

      expect(yield* present({})).toEqual({
        caller: "chosen",
        environment: facts.environment,
        ownerId,
        projectId,
      });

      for (const [claim, value, next] of [
        ["environment", facts.environment, neighbour.environment],
        ["owner_id", ownerId, neighbour.ownerId],
        ["project_id", projectId, neighbour.projectId],
      ] as const) {
        for (const changed of nearMisses(value, next)) {
          yield* expectRefused(present({ [claim]: changed }), claim, changed);
        }
      }
    }).pipe(
      Effect.provide(
        VercelIdentity.layer(
          {
            ...vercelSettings,
            grants: [
              { caller: "neighbour", ...neighbour },
              { caller: "chosen", ...pins },
            ],
          },
          publishedKeys
        )
      )
    );
  }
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
