import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";

import {
  GithubIdentity,
  IdentitySettingsInvalid,
  SupabaseIdentity,
  VercelIdentity,
} from "../src/index.ts";
import { publishedKeys } from "./fixtures/issuer.ts";
import {
  githubSettings,
  supabaseSettings,
  vercelSettings,
} from "./fixtures/profiles.ts";

const [githubGrant] = githubSettings.grants;

const [vercelGrant] = vercelSettings.grants;

const refusedPaths = <Service>(
  layer: Layer.Layer<Service, IdentitySettingsInvalid>
) =>
  Layer.build(layer).pipe(
    Effect.scoped,
    Effect.flip,
    Effect.map((failure) => {
      expect(failure).toBeInstanceOf(IdentitySettingsInvalid);

      return failure.paths;
    })
  );

type GithubPin =
  | "environment"
  | "ref"
  | "repositoryId"
  | "repositoryOwnerId"
  | "workflowRef";

const githubPaths = (
  grant: Partial<Readonly<Record<GithubPin, string>>>,
  audience: string = githubSettings.audience
) =>
  refusedPaths(
    GithubIdentity.layer(
      { audience, grants: [{ ...githubGrant, ...grant }] },
      publishedKeys
    )
  );

const vercelPaths = (
  grant: Partial<
    Readonly<Record<"environment" | "ownerId" | "projectId", string>>
  >,
  settings: Partial<Readonly<Record<"audience" | "teamSlug", string>>> = {}
) =>
  refusedPaths(
    VercelIdentity.layer(
      {
        ...vercelSettings,
        ...settings,
        grants: [{ ...vercelGrant, ...grant }],
      },
      publishedKeys
    )
  );

const supabasePaths = (
  settings: Partial<Readonly<Record<"audience" | "projectRef", string>>>,
  accountIds: readonly string[] = supabaseSettings.accountIds
) =>
  refusedPaths(
    SupabaseIdentity.layer(
      { ...supabaseSettings, ...settings, accountIds },
      publishedKeys
    )
  );

const spoiler = (symbol: string, place: number) => (value: string) => {
  const at = place % (value.length + 1);

  return `${value.slice(0, at)}${symbol}${value.slice(at)}`;
};

it.effect.prop(
  "refuses a wildcard placed anywhere in any setting",
  {
    place: Schema.Natural,
    symbol: Schema.Literals(["*", "?"]),
  },
  ({ place, symbol }) =>
    Effect.gen(function* wildcards() {
      const spoiled = spoiler(symbol, place);

      for (const pin of [
        "environment",
        "ref",
        "repositoryId",
        "repositoryOwnerId",
        "workflowRef",
      ] as const) {
        expect(
          yield* githubPaths({ [pin]: spoiled(githubGrant[pin]) })
        ).toEqual([`grants.0.${pin}`]);
      }

      for (const [pin, value] of [
        ["environment", "preview"],
        ["ownerId", vercelGrant.ownerId],
        ["projectId", vercelGrant.projectId],
      ] as const) {
        expect(yield* vercelPaths({ [pin]: spoiled(value) })).toEqual([
          `grants.0.${pin}`,
        ]);
      }

      expect(yield* githubPaths({}, spoiled(githubSettings.audience))).toEqual([
        "audience",
      ]);

      for (const key of ["audience", "teamSlug"] as const) {
        expect(
          yield* vercelPaths({}, { [key]: spoiled(vercelSettings[key]) })
        ).toEqual([key]);
      }

      for (const key of ["audience", "projectRef"] as const) {
        expect(
          yield* supabasePaths({ [key]: spoiled(supabaseSettings[key]) })
        ).toEqual([key]);
      }

      expect(
        yield* supabasePaths({}, supabaseSettings.accountIds.map(spoiled))
      ).toEqual(["accountIds.0"]);
    })
);

it.effect("refuses the audiences an issuer hands out by default", () =>
  Effect.gen(function* defaults() {
    for (const audience of [
      "https://github.com/example",
      "https://github.com",
      "HTTPS://GitHub.com/example",
    ]) {
      expect(yield* githubPaths({}, audience)).toEqual(["audience"]);
    }

    for (const audience of [
      "https://vercel.com/synthetic-team",
      "https://vercel.com",
      "HTTPS://Vercel.com/other-team",
    ]) {
      expect(yield* vercelPaths({}, { audience })).toEqual(["audience"]);
    }
  })
);

it.effect("refuses half-named refs, workflows, ids and blank pins", () =>
  Effect.gen(function* halfNamed() {
    expect(yield* githubPaths({ ref: "trunk" })).toEqual(["grants.0.ref"]);

    expect(yield* githubPaths({ workflowRef: "deploy.yml" })).toEqual([
      "grants.0.workflowRef",
    ]);

    expect(yield* githubPaths({ repositoryId: "example/shop" })).toEqual([
      "grants.0.repositoryId",
    ]);

    expect(yield* githubPaths({ environment: "" })).toEqual([
      "grants.0.environment",
    ]);
  })
);

it.effect(
  "refuses events, algorithms and misspelled pins it cannot honour",
  () =>
    Effect.gen(function* notConfigurable() {
      expect(
        yield* refusedPaths(
          GithubIdentity.layer(
            {
              ...githubSettings,
              grants: [
                {
                  ...githubGrant,
                  // @ts-expect-error -- a pull request can never be granted
                  eventNames: ["pull_request"],
                },
              ],
            },
            publishedKeys
          )
        )
      ).toEqual(["grants.0.eventNames.0"]);

      for (const algorithm of ["HS256", "none"]) {
        expect(
          yield* refusedPaths(
            SupabaseIdentity.layer(
              {
                ...supabaseSettings,
                // @ts-expect-error -- only public-key algorithms are configurable
                algorithm,
              },
              publishedKeys
            )
          )
        ).toEqual(["algorithm"]);
      }

      const { algorithm: _algorithm, ...withoutAlgorithm } = supabaseSettings;

      expect(
        yield* refusedPaths(
          // @ts-expect-error -- every project has to name its algorithm
          SupabaseIdentity.layer(withoutAlgorithm, publishedKeys)
        )
      ).toEqual(["algorithm"]);

      const misspelled = { ...vercelGrant, enviroment: "preview" };

      expect(
        yield* refusedPaths(
          VercelIdentity.layer(
            { ...vercelSettings, grants: [misspelled] },
            publishedKeys
          )
        )
      ).toEqual(["grants.0.enviroment"]);
    })
);

it.effect("refuses two grants that pin the same caller", () =>
  Effect.gen(function* ambiguous() {
    expect(
      yield* refusedPaths(
        GithubIdentity.layer(
          {
            ...githubSettings,
            grants: [
              { ...githubGrant, eventNames: ["push"] },
              { ...githubGrant, caller: "second" },
            ],
          },
          publishedKeys
        )
      )
    ).toEqual(["grants"]);

    expect(
      yield* refusedPaths(
        VercelIdentity.layer(
          {
            ...vercelSettings,
            grants: [
              vercelGrant,
              { ...vercelGrant, caller: "second", environment: "production" },
            ],
          },
          publishedKeys
        )
      )
    ).toEqual(["grants"]);
  })
);
