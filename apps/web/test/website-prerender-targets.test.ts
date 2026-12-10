import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { distinctPrerenderTargets } from "../website-build.js";

const segments = ["lore", "skills", "news", "café", "agents.md"] as const;

const variants = {
  encoded: (route: string) => encodeURI(route),
  none: undefined,
  repeated: (route: string) => route,
  trailingSlash: (route: string) => `${route}/`,
  upperCase: (route: string) => route.toUpperCase(),
} as const;

it.effect.prop(
  "two prerender routes that write one page file are refused",
  {
    pick: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 0 }))
    ),
    variant: Arbitrary.schema(
      Schema.Literals([
        "none",
        "repeated",
        "trailingSlash",
        "encoded",
        "upperCase",
      ])
    ),
  },
  ({ pick, variant }) =>
    Effect.gen(function* refuseSharedPageFiles() {
      const routes = ["/", ...segments.map((segment) => `/${segment}`)];
      const chosen = routes[pick + 1] ?? "/lore";
      const makeVariant = variants[variant];

      const planted =
        makeVariant === undefined ? routes : [...routes, makeVariant(chosen)];

      const result = yield* Effect.exit(distinctPrerenderTargets(planted));

      if (makeVariant === undefined) {
        expect(result._tag).toBe("Success");

        return;
      }

      const failure = yield* Effect.flip(distinctPrerenderTargets(planted));

      expect(result._tag).toBe("Failure");
      expect(failure._tag).toBe("PrerenderTargetCollision");
      expect(failure.message).toContain(chosen);
      expect(fenceMessage(failure.message)).toBeDefined();
    }).pipe(Effect.provide(NodeServices.layer))
);
