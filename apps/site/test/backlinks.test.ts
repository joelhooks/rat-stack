import { expect, it } from "@effect/vitest";
import {
  SiteGraph,
  SiteAdjacency,
  pageConnections,
} from "@rat-stack/core/site-graph";
import { Effect } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";

import {
  backlinkContext,
  buildBacklinkIndex,
} from "../scripts/backlink-lib.ts";
import {
  createComponentRegistry,
  renderSvxMarkdown,
} from "../scripts/component-registry.ts";
import { linkedFromComponent } from "../scripts/reference-components.ts";
import {
  fixtureBytes,
  dataFor,
  generatedReaderPage,
  staticAssetPageRoutes,
} from "./generated-content.js";

it.effect("counts unique referencing pages and ignores self-links", () =>
  Effect.sync(() => {
    const pages = [
      {
        bodyHtml: '<p>See <a href="/lore/b">B</a>.</p>',
        description: "First",
        route: "/lore/a",
        title: "A",
      },
      { bodyHtml: "", description: "Second", route: "/lore/b", title: "B" },
      {
        bodyHtml: '<p>Read <a href="/lore/b">B</a>.</p>',
        description: "Third",
        route: "/skills/c",
        title: "C",
      },
    ];

    const links = [
      { from: "/lore/a", to: "/lore/b" },
      { from: "/lore/a", to: "/lore/b" },
      { from: "/lore/b", to: "/lore/b" },
      { from: "/skills/c", to: "/lore/b" },
    ];

    const index = buildBacklinkIndex(pages, links);
    expect(index.get("/lore/b")).toHaveLength(2);
  })
);

it.effect(
  "previews real link context as escaped text with native expansion",
  () =>
    Effect.sync(() => {
      const context = backlinkContext(
        '<p>Earlier sentence. The &lt;script&gt; &amp; "quoted" <a href="/lore/b">B</a> explains this. Later sentence.</p>',
        "/lore/b"
      );

      expect(context).toBe('The <script> & "quoted" B explains this.');
      expect(
        backlinkContext(
          '<p id="p-1">Last <a href="/lore/b">B</a> line.<a aria-label="Link to this paragraph" class="paragraph-link" href="#p-1">¶</a></p>',
          "/lore/b"
        )
      ).toBe("Last B line.");

      const entry = {
        context,
        description: "One-line summary",
        route: "/lore/a",
        title: "A <title>",
      };

      const registry = createComponentRegistry({
        LinkedFrom: linkedFromComponent(new Map([["/lore/b", [entry]]])),
      });

      const source = '<LinkedFrom page="/lore/b" />';

      const rendered = {
        html: renderSvxMarkdown(source, "human", {}, registry),
        markdown: renderSvxMarkdown(source, "agent", {}, registry),
      };

      expect(rendered.html).toContain(
        "&lt;script&gt; &amp; &quot;quoted&quot;"
      );
      expect(rendered.html).not.toContain("<script>");
      expect(rendered.markdown).toContain("→ One-line summary → [Read page]");
      expect(rendered.markdown).not.toMatch(/<sup|inbound-count/u);
      expect(
        renderSvxMarkdown(
          source,
          "human",
          {},
          createComponentRegistry({
            LinkedFrom: linkedFromComponent(
              new Map([["/lore/b", [{ ...entry, context: context.repeat(8) }]]])
            ),
          })
        )
      ).toContain("<details><summary>Link context</summary>");
    })
);

const index = {
  ...dataFor("/_content/site-graph.json", SiteGraph),
  adjacency: dataFor("/_content/site-adjacency.json", SiteAdjacency),
};

const titles = {
  connections: "Connections",
  referencedBy: "Referenced by",
  peopleAndProjects: "People & projects",
  glossaryTerms: "Glossary terms",
};

it("publishes the same bounded cited groups in HTML and Markdown", () => {
  for (const route of staticAssetPageRoutes) {
    const markdown = fixtureBytes(
      route === "/" ? "/index.md" : `${route}.md`
    ).toString("utf-8");

    const root = parseDocument(generatedReaderPage(route));
    const section = DomUtils.getElementById("relationships", root.children);

    const sections = DomUtils.getElementsByTagName(
      "section",
      section?.children ?? []
    );

    const connections = pageConnections(index, route);

    for (const group of [
      "connections",
      "referencedBy",
      "peopleAndProjects",
      "glossaryTerms",
    ] as const) {
      const rows = connections[group];
      const title = titles[group];

      const matches = sections.filter((element) =>
        DomUtils.textContent(element).startsWith(title)
      );

      expect(matches.length, route).toBe(rows.length === 0 ? 0 : 1);
      const [match] = matches;

      if (match === undefined) {
        continue;
      }

      const items = DomUtils.getElementsByTagName("li", match.children);
      expect(items, route).toHaveLength(Math.min(20, rows.length));

      const lines =
        markdown.split(`\n## ${title}\n`).at(1)?.split("\n## ").at(0) ?? "";

      expect(
        lines.split("\n").filter((line) => line.startsWith("- ")),
        route
      ).toHaveLength(items.length);
      expect(lines.includes("](/graph.md)"), route).toBe(rows.length > 20);

      for (const item of items) {
        const [link] = DomUtils.getElementsByTagName("a", item.children);
        const href = link?.attribs.href ?? "";
        expect(
          rows.some(({ node, edge }) =>
            [node.routePath, node.url, edge.evidence[0].url].includes(href)
          ),
          route
        ).toBe(true);
        expect(lines, route).toContain(
          `](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`
        );
      }
    }

    expect(markdown, route).not.toContain("\n## Linked from\n");
    expect(markdown, route).not.toContain("\n## Relationships\n");
  }
});

it("resolves glossary links against the entry ids on the public glossary", () => {
  const glossary = parseDocument(generatedReaderPage("/glossary"));

  const anchors = new Set(
    DomUtils.getElementsByTagName("li", glossary.children).map(
      (item) => item.attribs.id
    )
  );

  for (const node of Object.values(index.nodes)) {
    if (node.kind === "glossary") {
      expect(anchors).toContain(node.id.slice("glossary:".length));
    }
  }

  for (const route of staticAssetPageRoutes) {
    const doc = parseDocument(generatedReaderPage(route));

    for (const link of DomUtils.getElementsByTagName("a", doc.children)) {
      const href = link.attribs.href ?? "";

      if (href.startsWith("/glossary#")) {
        expect(
          DomUtils.getElementById(href.slice(10), glossary.children),
          route
        ).not.toBeNull();
      }
    }
  }
});
