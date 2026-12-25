import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import type { JWTPayload } from "jose";

import {
  authorizeGithub,
  authorizeSupabase,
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

const JobWorkflow = Schema.Literals([
  "claim missing",
  "same file",
  "shared at a branch",
  "shared at a commit",
]);

const Pick = Schema.Int.check(Schema.isBetween({ maximum: 9999, minimum: 0 }));

const pickOne = <A>(items: readonly A[], pick: number) =>
  items.slice(pick % items.length).slice(0, 1);

const expectRefused = Effect.fnUntraced(function* expectRefused<A>(
  outcome: Effect.Effect<A, IdentityRefused | IssuerKeysUnavailable>,
  claim: string,
  value: string | undefined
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
        jobWorkflow: JobWorkflow,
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

    const shared = `example/tools/.github/workflows/${facts.file}.yml`;

    const sharedRef = {
      "claim missing": undefined,
      "same file": undefined,
      "shared at a branch": `${shared}@${ref}`,
      "shared at a commit": `${shared}@10040c56a8c0253d69db7c1f26a0d227275512e2`,
    }[facts.jobWorkflow];

    const jobWorkflowRef = sharedRef ?? chosen.workflowRef;

    const jobClaim =
      facts.jobWorkflow === "claim missing"
        ? {}
        : { job_workflow_ref: jobWorkflowRef };

    const neighbour = {
      caller: "neighbour",
      environment: `${chosen.environment}-next`,
      eventNames: [facts.event],
      ref: `${chosen.ref}-next`,
      repositoryId: `${chosen.repositoryId}7`,
      repositoryOwnerId: `${chosen.repositoryOwnerId}7`,
      workflowRef: `${chosen.workflowRef}-next`,
    } as const;

    const grants = [
      neighbour,
      sharedRef === undefined
        ? chosen
        : { ...chosen, jobWorkflowRef: sharedRef },
    ];

    const claims = {
      ...jobClaim,
      environment: chosen.environment,
      event_name: facts.event,
      jti: "synthetic-token-id",
      ref: chosen.ref,
      repository_id: chosen.repositoryId,
      repository_owner_id: chosen.repositoryOwnerId,
      run_attempt: "2",
      run_id: "9100200300",
      sha: "10040c56a8c0253d69db7c1f26a0d227275512e2",
      workflow_ref: chosen.workflowRef,
    };

    const plainRun = {
      caller: "chosen",
      jti: "synthetic-token-id",
      runAttempt: "2",
      runId: "9100200300",
      sha: "10040c56a8c0253d69db7c1f26a0d227275512e2",
    };

    const run =
      facts.jobWorkflow === "claim missing"
        ? plainRun
        : { ...plainRun, jobWorkflowRef };

    const misses = [
      ...missesOf([
        ["environment", chosen.environment, neighbour.environment],
        ["job_workflow_ref", jobWorkflowRef, neighbour.workflowRef],
        ["ref", chosen.ref, neighbour.ref],
        ["repository_id", chosen.repositoryId, neighbour.repositoryId],
        [
          "repository_owner_id",
          chosen.repositoryOwnerId,
          neighbour.repositoryOwnerId,
        ],
        ["workflow_ref", chosen.workflowRef, neighbour.workflowRef],
      ]),
      ...(sharedRef === undefined
        ? []
        : [undefined, chosen.workflowRef].map((value) => ({
            claim: "job_workflow_ref",
            value,
          }))),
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
        signToken("RS256", {
          ...github.claims,
          job_workflow_ref: undefined,
          ...claims,
          ...changes,
        }).pipe(Effect.flatMap(identity.identify));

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
            "job_workflow_ref",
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
      {
        misses: pinnedClaims(supabaseElliptic.claims, ["client_id", "sub"]),
        profile: supabaseElliptic,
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
  "Supabase: only a listed account using a listed app passes",
  {
    facts: Arbitrary.schema(
      Schema.Struct({ app: Slug, first: Id, second: Id })
    ),
    pick: Pick,
  },
  ({ facts, pick }) => {
    const claims = {
      client_id: `app-${facts.app}`,
      sub: account(facts.first),
    };

    const neighbour = {
      client_id: `${claims.client_id}7`,
      sub: account(facts.first + facts.second),
    };

    const lists = {
      accountIds: [claims.sub],
      clientIds: [`${claims.client_id}-other`, claims.client_id],
    } as const;

    const granted = { accountId: claims.sub, clientId: claims.client_id };

    const misses = missesOf([
      ["client_id", claims.client_id, neighbour.client_id],
      ["sub", claims.sub, neighbour.sub],
    ]);

    return Effect.gen(function* supabasePins() {
      expect(authorizeSupabase(claims, lists)).toEqual(Option.some(granted));

      for (const { claim, value } of misses) {
        expect(
          authorizeSupabase({ ...claims, [claim]: value }, lists),
          `${claim} = ${JSON.stringify(value)}`
        ).toEqual(Option.none());
      }

      yield* atNow;
      const identity = yield* SupabaseIdentity;

      const present = (changes: JWTPayload) =>
        signToken("ES256", {
          ...supabaseElliptic.claims,
          ...claims,
          ...changes,
        }).pipe(Effect.flatMap(identity.identify));

      expect(yield* present({})).toEqual(granted);

      for (const { claim, value } of pickOne(misses, pick)) {
        yield* expectRefused(present({ [claim]: value }), claim, value);
      }
    }).pipe(
      Effect.provide(
        SupabaseIdentity.layer({ ...supabaseSettings, ...lists }, publishedKeys)
      )
    );
  }
);
