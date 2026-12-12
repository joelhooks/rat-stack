import type {
  LoreEdge,
  LoreGraphSnapshot,
  LorePageReference,
} from "@rat-stack/lore/build";
import { Effect, Predicate } from "effect";

import type { SearchResource } from "../src/content-data.ts";
import { violation } from "./content-error.ts";
import { reviews } from "./garden.ts";

interface Relationship {
  readonly from: string;
  readonly kind: LoreEdge["kind"];
  readonly to: string;
}

const reference = ({ id, group, title, url }: LorePageReference) => ({
  id,
  group,
  title,
  url,
});

const graphError = (what: string) =>
  violation(
    what,
    "A reader must be able to follow each connection to one resource.",
    "check the routes and slugs in `apps/site/scripts/garden.ts` and the search index."
  );

export const resourceGraph = Effect.fn("resourceGraph")(function* resourceGraph(
  base: LoreGraphSnapshot,
  resources: readonly (typeof SearchResource.Type)[],
  related: readonly Relationship[]
) {
  const legacy = new Map(base.nodes.map((node) => [node.slug, node.id]));

  const nodes = new Map(
    base.nodes.map((node) => [
      node.id,
      legacy.get(node.slug) === node.id
        ? node
        : { ...node, slug: node.id.slice("ratstack://".length) },
    ])
  );

  const routes = new Map<string, string>();
  const links: Relationship[] = [...related];

  for (const item of resources) {
    if (item.kind !== "lore") {
      if (nodes.has(item.id)) {
        return yield* graphError(`Duplicate resource id ${item.id}.`);
      }

      nodes.set(item.id, {
        description: item.description,
        group: item.kind,
        id: item.id,
        slug: item.id.slice("ratstack://".length),
        terms: [],
        title: item.title,
        url: `https://ratstack.sh${item.routePath}`,
      });
    }

    if (item.kind === "term") {
      links.push({ from: item.id, kind: "explained-by", to: item.routePath });
      routes.set(`/glossary#${item.name}`, item.id);
    } else {
      routes.set(item.routePath, item.id);
    }
  }

  for (const review of reviews) {
    for (const { target, kind, label } of review.connections) {
      if (Predicate.isString(target)) {
        links.push({ from: review.route, kind, to: target });
        continue;
      }

      const known = nodes.get(target.url);

      if (known === undefined) {
        nodes.set(target.url, {
          ...target,
          id: target.url,
          title: label,
          description: label,
          terms: [],
        });
      } else if (known.slug !== target.slug || known.group !== target.group) {
        return yield* graphError(`Conflicting evidence for ${target.url}.`);
      }

      links.push({ from: review.route, kind, to: target.url });
    }
  }

  const all = [...nodes.values()];

  if (new Set(all.map((node) => node.slug)).size !== all.length) {
    return yield* graphError("Duplicate resource slug.");
  }

  const resolve = (key: string) =>
    nodes.get(routes.get(key) ?? routes.get(key.replace(/#.*$/u, "")) ?? key);

  const endpoint = (key: string) =>
    Effect.fromNullishOr(resolve(key)).pipe(
      Effect.mapError(() => graphError(`Unknown graph resource ${key}.`))
    );

  const curated = yield* Effect.validate(
    links,
    Effect.fnUntraced(function* connect({ from, kind, to }) {
      const start = yield* endpoint(from);
      const end = yield* endpoint(to);

      return { from: reference(start), kind, to: reference(end) };
    })
  );

  const canonical = (page: LorePageReference) =>
    reference(resolve(page.id) ?? page);

  const edges = new Map<string, LoreEdge>();

  for (const edge of [...base.edges, ...curated]) {
    const from = canonical(edge.from);
    const to = canonical(edge.to);
    edges.set(`${from.id}\u0000${edge.kind}\u0000${to.id}`, {
      ...edge,
      from,
      to,
    });
  }

  return { nodes: all, edges: [...edges.values()] } satisfies LoreGraphSnapshot;
});
