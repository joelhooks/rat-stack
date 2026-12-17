import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { toCatalog } from "../src/catalog-model.js";
import { projectDiscovery } from "../src/discovery.js";
import { echo, greet } from "./fixtures.js";

const fixture = (count: number, description: string) => {
  const [entry] = toCatalog([echo]).capabilities;

  if (entry === undefined) {
    throw new Error("Missing echo fixture");
  }

  return projectDiscovery({
    version: "1",
    capabilities: Array.from({ length: count }, (_, index) => ({
      ...entry,
      name: `desk.find${index}`,
      description,
    })),
  });
};

it.effect.prop(
  "a smaller page budget preserves exact coverage, order and cursors",
  {
    size: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 12 })),
    budget: Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 500 })),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  },
  ({ size, budget, limit }) =>
    Effect.gen(function* pages() {
      const { search } = fixture(size, "\n\t\u0000".repeat(500));
      const seen: string[] = [];

      for (let round = 0; round < size; round += 1) {
        const page = yield* search.handler({
          query: "find",
          limit,
          budgetTokens: budget,
          offset: seen.length,
        });

        if (page.mode !== "ranked") {
          throw new Error("Expected a ranked result");
        }

        expect(JSON.stringify(page).length).toBeLessThanOrEqual(budget * 4);
        expect(page.hits.length).toBeGreaterThan(0);
        expect(page.omitted.hits).toBe(
          Math.min(size - seen.length, limit) - page.hits.length
        );
        seen.push(...page.hits.map((hit) => hit.path));
        expect(page.remaining).toBe(size - seen.length);
        expect(page.next).toBe(seen.length === size ? null : seen.length);

        if (page.next === null) {
          break;
        }
      }

      expect(seen).toEqual(
        Array.from(
          { length: size },
          (_, index) => `desk.find${index}`
        ).toSorted()
      );
    })
);

it.effect(
  "indexes a namespace without declarations and never invents access for an absent path",
  () =>
    Effect.gen(function* details() {
      const projection = fixture(6, "Find the item");
      const page = yield* projection.search.handler({});
      expect(page).toMatchObject({
        mode: "index",
        namespaces: [
          {
            id: "desk",
            toolCount: 6,
            samples: ["desk.find0", "desk.find1", "desk.find2"],
          },
        ],
      });
      expect(JSON.stringify(page)).not.toContain("Promise");

      const { tools } = yield* projection.details.handler({
        paths: ["desk.find3", "absent.write"],
      });

      expect(tools[0]).toHaveProperty(
        "declaration",
        expect.stringContaining("Promise")
      );
      expect(tools).toMatchObject([
        {
          path: "desk.find3",
          example: "return await tools.desk.find3(input);",
        },
        { path: "absent.write", error: "unknown_tool" },
      ]);
      expect(
        yield* projection.search.handler({ namespace: "absent" })
      ).toMatchObject({ hits: [] });
    })
);

it.effect("hashes only the requested declarations", () =>
  Effect.gen(function* digest() {
    const one = projectDiscovery(toCatalog([echo]));
    const both = projectDiscovery(toCatalog([echo, greet]));
    const base = yield* one.types.handler({});
    expect(yield* one.types.handler({})).toEqual(base);
    expect((yield* both.types.handler({})).digest).not.toBe(base.digest);
    expect(
      (yield* both.types.handler({ namespace: "absent" })).declarations
    ).not.toContain("echo");
  })
);

it.effect(
  "namespace queries page through tools and ambiguous actions retain both matches",
  () =>
    Effect.gen(function* namespaces() {
      const [entry] = toCatalog([echo]).capabilities;

      if (!entry) {
        throw new Error("Missing fixture");
      }

      const { search } = projectDiscovery(
        {
          version: "1",
          capabilities: ["mail.read", "desk.read", "mail.list"].map((name) => ({
            ...entry,
            name,
            description: "Fixture",
          })),
        },
        new Map([
          ["desk", "x".repeat(5000)],
          ["mail", "x".repeat(5000)],
        ])
      );

      const index = yield* search.handler({ budgetTokens: 128 });
      expect(index).toMatchObject({ namespaces: [{ id: "desk" }], next: 1 });
      expect(JSON.stringify(index).length).toBeLessThanOrEqual(512);

      for (const query of [{ query: "mail" }, { namespace: "mail" }]) {
        expect(yield* search.handler({ ...query, limit: 1 })).toMatchObject({
          mode: "ranked",
          total: 2,
          next: 1,
        });
      }

      const page = yield* search.handler({ query: "read" });
      expect(page).toMatchObject({
        total: 2,
        hits: [{ path: "desk.read" }, { path: "mail.read" }],
      });
      expect(page).not.toHaveProperty("inline");
    })
);
