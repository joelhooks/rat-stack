import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Operator } from "../Operator.context.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { SHELF } from "./Shelf.id.ts";
import type { ShelfState } from "./ShelfState.ts";
import { statusAt } from "./ShelfState.ts";

export const ADOPTION_BUCKET_MIN = 5;

export const ADOPTION_TOP_ROUTES = 10;

const Bucket = Schema.Struct({ value: Schema.String, count: Schema.Int });

export const AdoptionReport = Schema.Struct({
  total: Schema.Int,
  requests: Schema.Array(Bucket),
  agents: Schema.Array(Bucket),
  models: Schema.Array(Bucket),
  stacks: Schema.Array(Bucket),
  sizeBands: Schema.Array(Bucket),
  citedRoutes: Schema.Array(Bucket),
  adoptionKinds: Schema.Array(Bucket),
  sins: Schema.Array(Bucket),
  mutantGenres: Schema.Array(Bucket),
  wallChoices: Schema.Array(Bucket),
});

export const bucketed = (values: readonly string[], top = Infinity) => {
  const counts = new Map<string, number>();

  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  const ranked = [...counts]
    .map(([value, count]) => ({ value, count }))
    .toSorted(
      (left, right) =>
        right.count - left.count || left.value.localeCompare(right.value)
    );

  const shown = ranked
    .filter(
      (bucket) =>
        bucket.count >= ADOPTION_BUCKET_MIN && bucket.value !== "other"
    )
    .slice(0, top);

  const folded =
    values.length - shown.reduce((sum, { count }) => sum + count, 0);

  return folded > 0 ? [...shown, { value: "other", count: folded }] : shown;
};

export const adoptionOf = (
  state: typeof ShelfState.Type,
  nowMillis: number
): typeof AdoptionReport.Type => {
  const requests = Object.values(state.requests);

  const qualified = requests.filter(
    (request) => request.proofKind !== undefined
  );

  return {
    total: requests.length,
    requests: bucketed(
      requests.map(
        (request) =>
          `${request.proofKind ?? "legacy"} · ${statusAt(request, nowMillis)}`
      )
    ),
    agents: bucketed(qualified.map((request) => request.agent ?? "unsaid")),
    models: bucketed(qualified.map((request) => request.modelSlug ?? "unsaid")),
    stacks: bucketed(qualified.flatMap((request) => request.stack ?? [])),
    sizeBands: bucketed(
      qualified.map((request) => request.sizeBand ?? "unsaid")
    ),
    citedRoutes: bucketed(
      qualified.flatMap((request) => request.citedRoutes ?? []),
      ADOPTION_TOP_ROUTES
    ),
    adoptionKinds: bucketed(
      qualified.flatMap((request) => request.adoptionKinds ?? [])
    ),
    sins: bucketed(
      qualified
        .filter((request) => request.proofKind === "sin")
        .map(
          (request) =>
            `${request.sinCategory ?? "other"} · ${request.severity ?? "unrated"}`
        )
    ),
    mutantGenres: bucketed(
      qualified.flatMap((request) =>
        request.mutantGenre === undefined ? [] : [request.mutantGenre]
      )
    ),
    wallChoices: bucketed(qualified.map((request) => request.wall ?? "unsaid")),
  };
};

export class SwagAdoption extends Domain.Query(
  "SwagAdoption",
  {
    input: {},
    success: AdoptionReport,
    middleware: [OperatorToken],
    rejects: [Unauthorized],
  },
  {
    description: `Joel's view: counts of requests by proof and status, agents, models, stacks, size bands, cited routes, adoption kinds, sins by severity and mutant genres. Every column comes from enums in events, and any value seen fewer than ${ADOPTION_BUCKET_MIN} times folds into other.`,
  }
) {}

export const SwagAdoptionLive = SwagAdoption.toLayer(
  Effect.gen(function* swagAdoptionHandler() {
    const shelves = yield* Shelf;

    return Effect.fn("SwagAdoption.handle")(function* handle() {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return adoptionOf(
        yield* shelves.get(SHELF),
        yield* Clock.currentTimeMillis
      );
    });
  })
);
