import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { DecoyPath, decoyPaths, defaultDecoyPaths } from "../src/decoys.ts";
import type { HostRoutes } from "../src/decoys.ts";
import { freshPorts, mount } from "./fixtures/host.ts";

const mountedWith = (
  routes: HostRoutes,
  decoys: readonly (typeof DecoyPath.Type)[] = decoyPaths
) => mount({ decoys, routes }).pipe(freshPorts(), Effect.asVoid);

const refusal = (
  routes: HostRoutes,
  decoys?: readonly (typeof DecoyPath.Type)[]
) =>
  mountedWith(routes, decoys).pipe(
    Effect.flip,
    Effect.map(({ clashes }) => clashes)
  );

const Spelling = Schema.Literals(["as-is", "upper", "percent", "slashes"]);

const respell = (symbol: string, spelling: typeof Spelling.Type) => {
  const spellings = {
    "as-is": symbol,
    percent: `%${symbol.codePointAt(0)?.toString(16).padStart(2, "0")}`,
    slashes: symbol === "/" ? "//" : symbol,
    upper: symbol.toUpperCase(),
  };

  return spellings[spelling];
};

const spelled = {
  decoy: DecoyPath,
  spellings: Arbitrary.array(Arbitrary.schema(Spelling), {
    maxLength: 24,
    minLength: 24,
  }),
  trailingSlash: Schema.Boolean,
};

it.effect.prop(
  "a host route is caught however it spells a decoy path",
  spelled,
  ({ decoy, spellings, trailingSlash }) =>
    Effect.gen(function* respelledRoute() {
      const route = [
        ...Array.from(decoy, (symbol, index) =>
          respell(symbol, spellings[index] ?? "as-is")
        ),
        trailingSlash ? "/" : "",
      ].join("");

      expect(yield* refusal({ exact: [route], prefixes: [] })).toEqual([
        { decoy, route, via: "exact" },
      ]);
    })
);

it.effect("one refusal names every clash and how each route matched", () =>
  Effect.gen(function* everyClash() {
    const clashes = yield* refusal({
      exact: ["/about", "/.env", "/terraform.tfstate"],
      prefixes: ["/V1/sys", "/docs/"],
    });

    expect(clashes).toEqual([
      { decoy: "/.env", route: "/.env", via: "exact" },
      {
        decoy: "/terraform.tfstate",
        route: "/terraform.tfstate",
        via: "exact",
      },
      { decoy: "/v1/sys/seal-status", route: "/V1/sys", via: "prefix" },
      { decoy: "/v1/sys/unseal", route: "/V1/sys", via: "prefix" },
    ]);
  })
);

it.effect("a catch-all prefix clashes with every decoy", () =>
  Effect.gen(function* catchAll() {
    for (const prefix of ["/", "", "//", "/*"]) {
      const clashes = yield* refusal({ exact: [], prefixes: [prefix] });
      expect(clashes.map(({ decoy }) => decoy)).toEqual(decoyPaths);
    }
  })
);

it.effect("the refusal tells the host how to fix it", () =>
  Effect.gen(function* refusalMessage() {
    const error = yield* mountedWith({ exact: ["/.env"], prefixes: [] }).pipe(
      Effect.flip
    );

    expect(error._tag).toBe("DecoyCollision");
    expect(error.message).toContain("/.env (exact /.env)");
    expect(error.message).toContain("Fix: ");
  })
);

it.effect("neighbouring routes and disabled decoys do not clash", () =>
  Effect.gen(function* neighbours() {
    yield* mountedWith(
      {
        exact: ["/", "/internal/archives", "/.env.example", "/mcp"],
        prefixes: ["/internal/archive/2020", "/v2/", "/.well-known/"],
      },
      defaultDecoyPaths
    );

    expect(yield* refusal({ exact: ["/mcp"], prefixes: [] })).toEqual([
      { decoy: "/mcp", route: "/mcp", via: "exact" },
    ]);
  })
);
