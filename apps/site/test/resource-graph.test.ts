import { expect, it } from "@effect/vitest";
import { LoreGraph } from "@rat-stack/lore";
import { Effect } from "effect";

import { reasonFor, reviewLink, reviews } from "../scripts/garden.ts";
import { resourceGraph } from "../scripts/resource-graph.ts";
import { prepareSearch } from "../src/search-content.js";
import {
  generatedReaderPage,
  loreGraphSnapshot,
  searchIndex,
} from "./generated-content.js";

const graphLayer = LoreGraph.layer(loreGraphSnapshot);

it.effect(
  "each indexed id opens its own resource, including both durability pages",
  () =>
    Effect.gen(function* resolveSearchIds() {
      const graph = yield* LoreGraph;

      for (const resource of searchIndex) {
        const result = yield* graph.path(resource.id, resource.id);
        expect(result.nodes.map((node) => node.id)).toEqual([resource.id]);
      }

      const legacy = yield* graph.path(
        "durability",
        "ratstack://systems/durability"
      );

      expect(legacy.edges).toHaveLength(0);
    }).pipe(Effect.provide(graphLayer))
);

it.effect(
  "a question leads to the parser, the rule, a behavior check and a deliberate exception",
  () =>
    Effect.gen(function* followFailureChoices() {
      const graph = yield* LoreGraph;
      const search = prepareSearch(searchIndex);

      const id =
        search("stop comparing error messages", 1).matches[0]?.id ?? "";

      const implementation = yield* graph.path(id, "code/search-kinds");
      expect(implementation.edges.map((edge) => edge.kind)).toEqual([
        "demonstrated-by",
      ]);
      expect(implementation.nodes.at(-1)?.url).toMatch(
        /\/blob\/[a-f0-9]{40}\/apps\/site\/src\/search-request\.ts#L/u
      );
      const rule = yield* graph.path(id, "rule/tagged-error-no-message-only");
      expect(rule.edges.map((edge) => edge.kind)).toEqual(["enforced-by"]);
      const check = yield* graph.path("error-model", "test/search-kinds");
      expect(check.edges.map((edge) => edge.kind)).toEqual(["verified-by"]);
      const exception = yield* graph.path(id, "auth");
      expect(exception.edges).toMatchObject([
        {
          kind: "exception-to",
          from: { id: "ratstack://systems/auth" },
          to: { id },
        },
      ]);
      const neighbors = yield* graph.neighbors(id, 1);
      expect(neighbors.neighbors.map(({ node }) => node.slug)).toContain(
        "community/devinjameson"
      );
    }).pipe(Effect.provide(graphLayer))
);

it("home highlights and reviewed answers are indexed for both people and agents", () => {
  const home = generatedReaderPage("/");
  const search = prepareSearch(searchIndex);

  for (const highlightRoute of [
    "/lore/infrastructure-as-effects",
    "/lore/cartridges",
    "/lore/the-fence",
  ]) {
    expect(home).toContain(highlightRoute);
  }

  for (const review of reviews) {
    const destination = reviewLink(review);
    const [match] = search(review.question, 1).matches;
    const html = generatedReaderPage(review.route);

    expect(html).toContain(`id="${destination.split("#")[1]}"`);
    expect(html).toContain(review.reviewed);
    expect(reasonFor(review.standing).length).toBeGreaterThan(0);
    expect(match?.routePath, review.question).toBe(review.route);
    expect(searchIndex.find((entry) => entry.id === match?.id)?.text).toContain(
      review.question
    );
  }

  for (const query of ["Worker hangs", "Worker hangs."]) {
    const [answer] = search(query, 1).matches;
    expect(answer?.routePath).toBe("/skills/durability");
    expect(answer?.excerpt).toMatch(
      /^What do I do when a Worker hangs\? .+\.$/u
    );
    expect(answer?.excerpt).not.toMatch(/https?:|##|…/u);
  }

  expect(search("Worker hangs", 1, "lore").matches[0]?.kind).toBe("lore");
});

it.effect(
  "a broken connection fails the build with both missing destinations",
  () =>
    Effect.gen(function* rejectMissingResources() {
      const errors = yield* resourceGraph(
        {
          edges: [],
          nodes: loreGraphSnapshot.nodes.filter(
            (node) =>
              node.id.startsWith("ratstack://lore/") ||
              node.id.startsWith("ratstack://systems/")
          ),
        },
        searchIndex,
        [
          {
            from: "/skills/effect-style",
            kind: "verified-by",
            to: "/missing/test",
          },
          {
            from: "/skills/effect-style",
            kind: "enforced-by",
            to: "/missing/rule",
          },
        ]
      ).pipe(Effect.flip);

      expect(String(errors)).toContain("/missing/test");
      expect(String(errors)).toContain("/missing/rule");
    })
);
