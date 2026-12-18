import type { SkillBundle } from "@rat-stack/capability/skill-bundle";
import { IsoDate } from "@rat-stack/core/contracts";
import { SiteIndex } from "@rat-stack/core/site-graph";
import type { SiteGraphValue, SiteNodeValue } from "@rat-stack/core/site-graph";
import { contentLinks, readWikiRefs } from "@rat-stack/lore/wiki-compiler";
import { Effect, Predicate, Schema } from "effect";

import type { SearchResource } from "../src/content-data.ts";
import { agentSkillPath } from "../src/content-routes.ts";
import { publishAgentGuide, publishedRoute } from "./agent-discovery.ts";
import type { Cartridge } from "./cartridges.ts";
import { buildError } from "./content-error.ts";
import { reviews } from "./garden.ts";
import { graphBuilder, origin } from "./site-graph-builder.ts";
import type { Builder } from "./site-graph-builder.ts";
import { collectCartridges } from "./site-graph-cartridges.ts";
import { collectCommunity } from "./site-graph-community.ts";
import type { CommunityInputs } from "./site-graph-community.ts";
import { frontmatterData, parseContentMarkdown } from "./svx-ast.ts";
import type { UnlinkedMention } from "./unlinked-mentions.ts";

interface DocumentSource {
  readonly routePath: string;
  readonly sourcePath: string;
  readonly rawText: string;
}

interface Inputs extends CommunityInputs {
  readonly cartridges: readonly Cartridge[];
  readonly related: readonly {
    readonly from: string;
    readonly to: string;
    readonly kind: "explained-by" | "related-topic" | "features";
  }[];
  readonly routes: readonly string[];
  readonly search: readonly (typeof SearchResource.Type)[];
  readonly documents: readonly DocumentSource[];
  readonly bundle: typeof SkillBundle.Type;
  readonly mentions: readonly UnlinkedMention[];
  readonly cards: readonly {
    readonly id: string;
    readonly claim: string;
    readonly routePath: string;
    readonly terms: readonly string[];
    readonly prerequisites: readonly string[];
  }[];
}

const pageKind = (route: string): SiteNodeValue["kind"] => {
  const [, section] = route.split("/");

  if (route.split("/").length < 3) {
    return "page";
  }

  const sections = new Map<string, SiteNodeValue["kind"]>([
    ["lore", "lore"],
    ["systems", "system"],
    ["skills", "skill"],
    ["resources", "resource"],
    ["prompts", "prompt"],
  ]);

  return sections.get(section ?? "") ?? "page";
};

const collectPages = (graph: Builder, input: Inputs) => {
  const terms = new Map<string, string>();

  for (const item of input.search) {
    const { routePath, id, title } = item;

    if (item.kind === "term") {
      const fragment = `/glossary#${item.name}`;

      const term = graph.add(
        {
          id: `glossary:${item.name}`,
          kind: "glossary",
          label: title,
          url: origin + fragment,
          routePath: fragment,
        },
        [id]
      );

      terms.set(title.toLowerCase(), term);
      graph.connect(term, routePath, "explained-by", {
        url: origin + fragment,
        label: title,
        basis: "Glossary teaching route",
        sourcePath: item.sourcePath,
        locator: `glossaryDefinitions[${title}]`,
        excerpt: item.description,
      });
      continue;
    }

    if (item.kind === "person" || item.kind === "video") {
      graph.alias(id, graph.resolve(routePath)?.id ?? routePath);
      continue;
    }

    graph.add(
      {
        id: `page:${routePath}`,
        kind: pageKind(routePath),
        label: title,
        url: origin + routePath,
        routePath,
      },
      [id]
    );

    if (item.kind === "skill") {
      if (publishAgentGuide) {
        graph.alias(agentSkillPath(item.name), `page:${routePath}`);
      }

      graph.alias(`${routePath}/SKILL.md`, `page:${routePath}`);
    }
  }

  for (const routePath of new Set(input.routes)) {
    if (publishedRoute(routePath) && graph.resolve(routePath) === undefined) {
      graph.add({
        id: `page:${routePath}`,
        kind: "page",
        label: routePath,
        url: origin + routePath,
        routePath,
      });
    }
  }

  for (const node of Object.values(input.community.nodes)) {
    if (node.kind === "page") {
      const route = node.id.slice(5);
      const id = graph.resolve(route)?.id ?? `page:${route.split("#")[0]}`;
      graph.alias(node.id, id);
      graph.alias(route, id);
    }
  }

  return terms;
};

const principles = (graph: Builder, bundle: typeof SkillBundle.Type) => {
  const docs: DocumentSource[] = [];

  for (const skill of bundle) {
    for (const file of skill.files) {
      if (!file.path.startsWith("principles/") || !file.path.endsWith(".md")) {
        continue;
      }

      const relative = `${skill.name}/${file.path}`;
      const sourcePath = `skills/${relative}`;
      const url = `https://github.com/joelhooks/rat-stack/blob/main/${sourcePath}`;
      const label = file.text.split("\n")[0]?.replace(/^# +/u, "") ?? file.path;

      const id = graph.add(
        { id: `principle:${relative}`, kind: "principle", label, url },
        [url, `/${sourcePath}`, `skill://rat-stack/${relative}`]
      );

      graph.connect(`/skills/${skill.name}`, id, "lists", {
        url,
        label,
        basis: "Bundled principle",
        sourcePath,
        locator: file.path,
      });
      docs.push({
        routePath: `/${sourcePath}`,
        sourcePath,
        rawText: file.text,
      });
    }
  }

  return docs;
};

const external = (graph: Builder, url: string, label = url) =>
  graph.resolve(url)?.id ??
  graph.add({ id: `source:${url}`, kind: "source", url, label }, [url]);

const destination = (
  graph: Builder,
  href: string,
  route: string,
  fallback?: string
) => {
  const target = new URL(
    href.replace("__RATSTACK_ORIGIN__", origin),
    route.startsWith("/skills/") && !route.endsWith(".md")
      ? `${origin}${route}/`
      : origin + route
  );

  if (target.origin === origin) {
    const path = target.pathname.replace(/\/$/u, "") || "/";

    return publishedRoute(path)
      ? (graph.resolve(path + target.hash)?.id ??
          graph.resolve(path)?.id ??
          path)
      : undefined;
  }

  return target.protocol === "https:" ? external(graph, target.href) : fallback;
};

const metadata = Schema.Struct({
  terms: Schema.optionalKey(Schema.Array(Schema.String)),
  sources: Schema.optionalKey(
    Schema.Array(
      Schema.Union([
        Schema.String,
        Schema.Struct({ url: Schema.optionalKey(Schema.String) }),
      ])
    )
  ),
  url: Schema.optionalKey(Schema.String),
  credit: Schema.optionalKey(Schema.String),
});

const teachingTerm = (
  graph: Builder,
  terms: ReadonlyMap<string, string>,
  label: string
) => {
  const id = terms.get(label.toLowerCase()) ?? `topic:${label}`;

  return (
    graph.resolve(id)?.id ??
    graph.add({
      id,
      kind: "topic",
      label,
      url: `${origin}/community#${encodeURIComponent(id)}`,
    })
  );
};

export const collectDocument = (
  graph: Builder,
  terms: ReadonlyMap<string, string>,
  doc: DocumentSource
) => {
  const { rawText, routePath, sourcePath } = doc;
  const root = parseContentMarkdown(rawText);
  const page = graph.resolve(routePath);
  const url = page?.url ?? origin + routePath;
  const evidence = { url, label: page?.label ?? routePath, sourcePath };

  for (const { href, line } of contentLinks(root, false, false, sourcePath)) {
    if (href.startsWith("#")) {
      continue;
    }

    const to = destination(graph, href, routePath);

    if (to !== undefined && to !== page?.id) {
      graph.connect(routePath, to, "link", {
        ...evidence,
        basis: "Explicit link",
        locator: `L${line} ${href}`,
      });
    }
  }

  for (const { target: ref, line } of readWikiRefs(root, sourcePath)
    .references) {
    graph.connect(routePath, ref.page || routePath, "transcludes", {
      ...evidence,
      basis: "Quoted block",
      locator: `L${line} ${ref.page}#${ref.id}`,
    });
  }

  collectMetadata(graph, terms, doc, evidence);
};

const collectMetadata = (
  graph: Builder,
  terms: ReadonlyMap<string, string>,
  { rawText, sourcePath, routePath }: DocumentSource,
  evidence: {
    readonly url: string;
    readonly label: string;
    readonly sourcePath: string;
  }
) => {
  const { url } = evidence;

  const fields = Schema.decodeSync(metadata)(
    frontmatterData(rawText, sourcePath)
  );

  for (const term of fields.terms ?? []) {
    graph.connect(routePath, teachingTerm(graph, terms, term), "teaches-term", {
      ...evidence,
      basis: "Declared term",
      locator: `terms[${term}]`,
    });
  }

  const cite = (href: string, locator: string) => {
    const to = destination(graph, href, routePath, href);

    if (to === undefined) {
      return;
    }

    graph.connect(routePath, to, "citation", {
      ...evidence,
      url: href.startsWith("https://") ? href : url,
      basis: "Frontmatter citation",
      locator,
    });
  };

  for (const [index, source] of (fields.sources ?? []).entries()) {
    const href = Predicate.isString(source) ? source : source.url;

    if (
      href !== undefined &&
      (href.startsWith("https://") || href.startsWith("/"))
    ) {
      cite(href, `sources[${index}]`);
    }
  }

  if (fields.url !== undefined) {
    cite(fields.url, "url");
  }

  const credit = fields.credit
    ?.split(" ")
    .find((word) => word.startsWith("https://"));

  if (credit !== undefined) {
    cite(credit, "credit");
  }
};

const collectTeaching = (
  graph: Builder,
  input: Inputs,
  terms: ReadonlyMap<string, string>
) => {
  const sources = new Map(input.documents.map((doc) => [doc.routePath, doc]));

  for (const card of input.cards) {
    const id = graph.add({
      id: `learn:${card.id}`,
      kind: "learn",
      label: card.claim,
      url: origin + card.routePath,
    });

    const evidence = {
      label: card.claim,
      url: origin + card.routePath,
      sourcePath: sources.get(card.routePath)?.sourcePath ?? card.routePath,
      basis: "Learning card",
    };

    graph.connect(id, card.routePath, "explained-by", {
      ...evidence,
      locator: card.id,
    });

    for (const required of card.prerequisites) {
      graph.connect(id, `learn:${required}`, "prerequisite", {
        ...evidence,
        locator: `prerequisites[${required}]`,
      });
    }

    for (const term of card.terms) {
      graph.connect(id, teachingTerm(graph, terms, term), "teaches-term", {
        ...evidence,
        locator: `terms[${term}]`,
      });
    }
  }

  for (const mention of input.mentions) {
    const doc = sources.get(mention.from);
    const id = terms.get(mention.term.toLowerCase());

    if (
      doc !== undefined &&
      id !== undefined &&
      doc.rawText.replaceAll(/\s+/gu, " ").includes(mention.context)
    ) {
      graph.connect(mention.from, id, "mentions-term", {
        sourcePath: doc.sourcePath,
        locator: `prose: ${mention.term}`,
        excerpt: mention.context,
        url: origin + mention.from,
        label: mention.title,
        basis: "Exact glossary term in eligible prose",
      });
    }
  }
};

const collectGarden = (graph: Builder, related: Inputs["related"]) => {
  const sourcePath = "apps/site/scripts/garden.ts";

  for (const review of reviews) {
    for (const { target, kind, label } of review.connections) {
      const to = Predicate.isString(target)
        ? target
        : external(graph, target.url, label);

      graph.connect(review.route, to, kind, {
        url: origin + review.route,
        label,
        basis: "Garden review",
        sourcePath,
        locator: `${review.route} / ${label}`,
        checked: Schema.decodeSync(IsoDate)(review.reviewed),
      });
    }
  }

  for (const { from, to, kind } of related) {
    if (
      kind === "features" ||
      (from.startsWith("/tube/") && kind === "explained-by")
    ) {
      continue;
    }

    graph.connect(from, to, kind, {
      url: origin + from,
      label: to,
      basis: kind === "related-topic" ? "Garden topic guide" : "Prompt guide",
      sourcePath:
        kind === "related-topic"
          ? sourcePath
          : "apps/site/scripts/generate-content.ts",
      locator: `${from} → ${to}`,
    });
  }
};

export const compileSiteGraph = (input: Inputs) => {
  const graph = graphBuilder();
  collectCommunity(graph, input);
  const terms = collectPages(graph, input);
  collectCartridges(graph, input.cartridges);
  collectGarden(graph, input.related);

  for (const doc of [...input.documents, ...principles(graph, input.bundle)]) {
    collectDocument(graph, terms, doc);
  }

  collectTeaching(graph, input, terms);

  return graph.finish();
};

export const buildSiteGraph = Effect.fn("buildSiteGraph")(
  function* buildSiteGraph(input: Inputs) {
    const index = yield* Effect.try({
      try: () => compileSiteGraph(input),
      catch: (cause) => buildError("site graph", "public content", cause),
    });

    return yield* Schema.decodeEffect(SiteIndex)(index);
  }
);

export const graphMarkdown = (graph: SiteGraphValue) =>
  [
    "# Site graph",
    "",
    "Each edge runs from the first node to the second. Citations follow each edge.",
    "",
    ...graph.edges.flatMap((edge) => [
      `- \`${edge.from}\` → **${edge.kind}** → \`${edge.to}\``,
      ...edge.evidence.map(
        (item) =>
          `  - [${item.basis}](<${item.url}>) · \`${item.sourcePath}\` · ${item.locator}`
      ),
    ]),
    "",
  ].join("\n");
