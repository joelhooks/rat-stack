import type {
  SiteNodeValue,
  SiteEdgeValue,
  SiteEvidenceValue,
  SiteRelationValue,
  SiteIndexValue,
} from "@rat-stack/core/site-graph";

import { violation } from "./content-error.ts";

export const origin = "https://ratstack.sh";

const invalid = (what: string) =>
  violation(
    what,
    "Each public graph identifier must resolve to one node.",
    "check the cited source and aliases in `apps/site/scripts/site-graph.ts`."
  );

export const graphBuilder = () => {
  const nodes = new Map<string, SiteNodeValue>();
  const aliases = new Map<string, string>();
  const facts: SiteEdgeValue[] = [];
  const resolve = (key: string) => nodes.get(aliases.get(key) ?? key);

  const alias = (key: string, id: string) => {
    const existing = aliases.get(key);

    if (
      (existing !== undefined && existing !== id) ||
      (nodes.has(key) && key !== id)
    ) {
      throw invalid(`Ambiguous alias ${key} for ${existing ?? key} and ${id}.`);
    }

    if (key !== id) {
      aliases.set(key, id);
    }
  };

  const add = (
    node: Omit<SiteNodeValue, "aliases">,
    keys: readonly string[] = []
  ) => {
    const prior = resolve(node.id);

    if (
      prior !== undefined &&
      (prior.id !== node.id ||
        prior.kind !== node.kind ||
        prior.url !== node.url)
    ) {
      throw invalid(`Conflicting node ${node.id}.`);
    }

    nodes.set(node.id, { ...prior, ...node, aliases: [] });

    for (const key of keys) {
      alias(key, node.id);
    }

    if (node.routePath !== undefined) {
      alias(node.routePath, node.id);
      alias(origin + node.routePath, node.id);
    }

    return node.id;
  };

  const connect = (
    from: string,
    to: string,
    kind: SiteRelationValue,
    source: SiteEvidenceValue
  ) => {
    facts.push({ from, to, kind, evidence: [source] });
  };

  const endpoint = (key: string) => {
    const node = resolve(key);

    if (node === undefined) {
      throw invalid(`Unknown site graph endpoint ${key}.`);
    }

    return node.id;
  };

  const finish = (): SiteIndexValue => {
    const keys = new Map<string, string[]>();
    const adjacency = new Map<string, number[]>();

    for (const id of nodes.keys()) {
      keys.set(id, []);
      adjacency.set(id, []);
    }

    for (const [key, id] of aliases) {
      keys.get(endpoint(id))?.push(key);
    }

    const edges = new Map<string, SiteEdgeValue>();

    for (const fact of facts) {
      const from = endpoint(fact.from);
      const to = endpoint(fact.to);
      const key = JSON.stringify([from, fact.kind, to]);
      const current = edges.get(key);

      if (current === undefined) {
        for (const id of new Set([from, to])) {
          adjacency.get(id)?.push(edges.size);
        }

        edges.set(key, { ...fact, from, to });
      } else if (
        !current.evidence.some(
          (item) => JSON.stringify(item) === JSON.stringify(fact.evidence[0])
        )
      ) {
        edges.set(key, {
          ...current,
          evidence: [...current.evidence, fact.evidence[0]],
        });
      }
    }

    return {
      version: 1,
      nodes: Object.fromEntries(
        [...nodes].map(([id, node]) => [
          id,
          { ...node, aliases: keys.get(id) ?? [] },
        ])
      ),
      aliases: Object.fromEntries(aliases),
      edges: [...edges.values()],
      adjacency: Object.fromEntries(adjacency),
    };
  };

  return { add, alias, resolve, connect, finish };
};

export type Builder = ReturnType<typeof graphBuilder>;
