import { expect, it } from "@effect/vitest";
import { completeRoster, authorEvidence } from "@rat-stack/core/cafe-people";
import { CommunityQuery, adjacent } from "@rat-stack/core/community-graph";
import { CafeData, PersonId } from "@rat-stack/core/contracts";
import { Effect, Layer, Schema } from "effect";

import { TubeVideo } from "../../web/src/client/tube/data.ts";
import { buildCommunity } from "../scripts/community-graph.ts";
import { communityNeighbors } from "../src/capabilities/community.js";
import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "public adjacency has two real endpoints, distinct citations and no profile pairs",
    () =>
      Effect.gen(function* checkIndex() {
        const store = yield* ContentStore;
        const graph = yield* store.community;
        const cafe = yield* store.cafe;
        expect(
          Object.values(graph.nodes).filter((node) => node.kind === "profile")
        ).toHaveLength(cafe.people.length);

        for (const [index, edge] of graph.edges.entries()) {
          const from = yield* Effect.fromNullishOr(graph.nodes[edge.from]);
          const to = yield* Effect.fromNullishOr(graph.nodes[edge.to]);
          expect([from.kind, to.kind]).not.toEqual(["profile", "profile"]);
          expect(graph.adjacency[from.id]).toContain(index);
          expect(graph.adjacency[to.id]).toContain(index);
          expect(edge.evidence.length).toBeGreaterThan(0);
          expect(
            new Set(edge.evidence.map((source) => JSON.stringify(source))).size
          ).toBe(edge.evidence.length);

          for (const item of edge.evidence) {
            expect(new URL(item.url).protocol).toBe("https:");
          }
        }
      })
  );
  test.effect(
    "the reader and bounded tool return the same cited selection and distinguish an unknown id",
    () =>
      Effect.gen(function* checkReader() {
        const store = yield* ContentStore;
        const cafe = yield* store.cafe;

        const person = yield* Effect.fromNullishOr(
          completeRoster(cafe).people.find((row) => row.kind === "person")
        );

        const nodeId = `profile:${person.id}`;
        const result = yield* communityNeighbors.handler({ nodeId, limit: 1 });
        const first = yield* Effect.fromNullishOr(result.neighbors.at(0));

        const page = yield* store.readIndexed(
          `ratstack://community/${person.id}`
        );

        expect(page.text).toContain(first.node.id);

        for (const item of first.edge.evidence) {
          expect(page.text).toContain(item.url);

          if (item.checked !== undefined) {
            expect(page.text).toContain(item.checked);
          }
        }

        const rest = yield* communityNeighbors.handler({ nodeId, offset: 1 });
        expect(rest.neighbors).not.toContainEqual(first);
        expect(result.nextOffset).toBe(result.total > 1 ? 1 : null);

        const filtered = yield* communityNeighbors.handler({
          nodeId,
          relation: first.edge.kind,
        });

        expect(filtered.neighbors.map((row) => row.node.id)).toContain(
          first.node.id
        );
        expect(Schema.is(CommunityQuery)({ nodeId, limit: 51 })).toBe(false);
        expect(
          (yield* Effect.flip(
            communityNeighbors.handler({ nodeId: "profile:absent-test" })
          ))._tag
        ).toBe("ResourceNotFound");
      })
  );
  test.effect(
    "shared authors, owner fallback, entry history and publisher evidence survive regeneration without guessing speakers",
    () =>
      Effect.gen(function* checkJoins() {
        const store = yield* ContentStore;
        const data = yield* store.cafe;
        const seed = yield* Effect.fromNullishOr(data.people.at(0));
        const story = yield* Effect.fromNullishOr(data.news.at(0));
        const url = "https://github.com/test-org/example";

        const handle = {
          ...seed.handles[0],
          kind: "github",
          handle: "test-org",
          source: url,
          url,
        };

        const channelUrl = "https://www.youtube.com/@publisher";

        const profile = {
          ...seed,
          handles: [
            handle,
            {
              ...handle,
              kind: "youtube",
              handle: "@publisher",
              url: channelUrl,
            },
          ],
          entry: { kind: "news", rows: [url] },
          videos: [],
          repos: [],
          topics: [],
        };

        const cafe = yield* Schema.decodeUnknownEffect(CafeData)({
          ...data,
          projects: [],
          people: [
            {
              ...profile,
              id: "one",
              avatar: { ...seed.avatar, path: "/avatars/one.jpg" },
            },
            { ...profile, id: "two", handles: [handle] },
          ],
          news: [
            {
              ...story,
              repo: "test-org/example",
              url,
              source: url,
              author: { github: "TEST-ORG", x: null },
            },
          ],
        });

        const video = yield* Schema.decodeUnknownEffect(TubeVideo)({
          id: "abcdefghijk",
          slug: "one-and-two-present",
          title: "Two presents",
          channel: "Publisher",
          channelUrl,
          url: "https://www.youtube.com/watch?v=abcdefghijk",
          basis: "description",
          checked: seed.updated,
          published: seed.updated,
          durationSeconds: 30,
          theme: "effect",
          tier: "C",
          take: "A recorded lesson.",
        });

        const inputs = {
          videos: [video],
          routes: new Map<string, string>(),
          peers: [],
          lore: [],
          titles: new Map<string, string>(),
        };

        const graph = yield* buildCommunity({ ...inputs, cafe });

        const authors = adjacent(graph, `news:${url}`).filter(
          (row) => row.node.kind === "profile"
        );

        expect(authors.map((row) => row.node.id)).toEqual([
          "profile:one",
          "profile:two",
        ]);

        for (const row of authors) {
          expect(row.edge.evidence.map((item) => item.basis)).toContain(
            "github author handle"
          );
        }

        expect(
          adjacent(graph, `entry:${url}`).map((row) => row.edge.kind)
        ).toEqual(["entry-news", "entry-news"]);
        expect(
          adjacent(graph, `video:${video.url}`)
            .filter((row) => row.node.kind === "profile")
            .map((row) => [row.node.id, row.edge.kind])
        ).toEqual([["profile:one", "published"]]);
        const first = yield* Effect.fromNullishOr(cafe.people.at(0));
        const row = yield* Effect.fromNullishOr(cafe.news.at(0));
        expect(
          authorEvidence(
            first,
            { ...row, author: { github: null, x: null } },
            true
          ).map((item) => item.basis)
        ).toEqual(["GitHub repository owner fallback"]);
        const without = { ...cafe, people: cafe.people.slice(1) };
        const rebuilt = yield* buildCommunity({ ...inputs, cafe: without });
        expect(rebuilt.nodes["profile:one"]).toBeUndefined();
        expect(
          rebuilt.edges.some((edge) =>
            [edge.from, edge.to].includes("profile:one")
          )
        ).toBe(false);
        expect(
          completeRoster(without).people.map((person) => person.id)
        ).toEqual(["two"]);

        expect(
          completeRoster(cafe).people.map((person) => person.avatar)
        ).toContain("/avatars/one.jpg");
        expect(
          completeRoster(without).people.map((person) => person.avatar)
        ).not.toContain("/avatars/one.jpg");

        const many = {
          ...cafe,
          people: Array.from({ length: 101 }, (_, index) => ({
            ...first,
            id: PersonId.make(`member-${index}`),
          })),
        };

        expect(completeRoster(many).people).toHaveLength(101);
        expect(
          (yield* buildCommunity({ ...inputs, cafe: many })).nodes[
            "profile:member-100"
          ]
        ).toBeDefined();
      })
  );
});
