import { expect, it } from "@effect/vitest";
import { compileWiki } from "@rat-stack/lore/wiki-compiler";
import { Effect } from "effect";

import {
  renderBrainDocument,
  renderBrainMarkdown,
} from "../scripts/component-registry.ts";
import { paragraphAnchors } from "../scripts/content-blocks.ts";
import { parseLorePage } from "../scripts/content-lib.ts";
import { renderMarkdownHtml } from "../scripts/markdown-html.ts";
import { stableHeadingIds } from "../scripts/stable-heading-ids.ts";
import { frontmatterData } from "../scripts/svx-ast.ts";

const source = `---
title: Claims
---

# Heading {#Heading_1}

- First claim {#Claim_1}
  - Nested detail

> [!NOTE]
> Body. {#Body_1}

<HumanOnly>

Visible to people.

</HumanOnly>

<AgentOnly>

Visible to agents.

</AgentOnly>
`;

const render = (sourcePath: string) => {
  const { root } = renderBrainDocument(source, "human", { sourcePath });

  const html = renderMarkdownHtml(source, {
    root,
    sourcePath,
    rehypePlugins: [paragraphAnchors(source, [], root), stableHeadingIds],
  });

  const markdown = renderBrainMarkdown(source, "agent", { sourcePath });

  return { html, markdown };
};

it("renders both Brain suffixes through the same strict tree and existing island renderers", () => {
  const current = render(".brain/areas/claims.mdfx");
  expect(render(".brain/areas/claims.svx")).toEqual(current);
  expect(current.html).toContain('<h1 id="Heading_1">Heading</h1>');
  expect(current.html).toContain('<li id="Claim_1">');
  expect(current.html).toContain('<p id="Body_1">Body.');
  expect(current.html).toContain("Visible to people.");
  expect(current.html).not.toContain("Visible to agents.");
  expect(current.markdown).toContain("Visible to agents.");
  expect(current.markdown).not.toContain("Visible to people.");
  expect(current.markdown).not.toContain("{#");
});

it("reserves authored IDs before generating block hashes and keeps code markers literal", () => {
  const hash = "p-185f8db32271";
  const sourcePath = "claims.mdfx";
  const raw = `Hello\n\nLater {#${hash}}\n\nShow \`{#literal}\`.`;

  const { root } = renderBrainDocument(raw, "human", { sourcePath });

  const html = renderMarkdownHtml(raw, {
    root,
    sourcePath,
    rehypePlugins: [paragraphAnchors(raw, [], root), stableHeadingIds],
  });

  expect(html).toContain(`<p id="${hash}-2">Hello`);
  expect(html).toContain(`<p id="${hash}">Later`);
  expect(html).toContain("<code>{#literal}</code>");
});

it("keeps BOM-prefixed metadata in the agent projection", () => {
  expect(
    renderBrainMarkdown(`\uFEFF${source}`, "agent", {
      sourcePath: "claims.mdfx",
    })
  ).toMatch(/^---\ntitle: Claims\n---/u);
});

it("reads BOM-prefixed metadata on ordinary Markdown pages", () => {
  expect(
    frontmatterData("\uFEFF---\ntitle: Ordinary\n---\n# Heading", "ordinary.md")
  ).toEqual({
    title: "Ordinary",
  });
});

it("names invalid MDFX frontmatter and its source line", () => {
  expect(() =>
    frontmatterData("---\n- not-a-mapping\n---\n# Heading", "broken.mdfx")
  ).toThrow(/broken\.mdfx:\d+: Invalid MDFX frontmatter/u);
});

it.effect(
  "matches the Wiki and site heading sequences for ordinary Markdown",
  () =>
    Effect.gen(function* identicalHeadingIds() {
      const sourcePath = "ordinary.md";
      const raw = "# Same Heading\n\n## Same Heading\n\n## Inline `code`\n";

      const compiled = yield* compileWiki({
        origin: "https://wiki.example.test",
        pages: [
          {
            group: "wiki",
            id: "ordinary",
            routePath: "/ordinary",
            sourcePath,
            text: raw,
            title: "Ordinary",
            url: "https://wiki.example.test/ordinary",
          },
        ],
      });

      const html = renderMarkdownHtml(raw, {
        sourcePath,
        rehypePlugins: [stableHeadingIds],
      });

      const rendered = [...html.matchAll(/<h[1-6] id="(?<id>[^"]+)"/gu)].map(
        ({ groups }) => groups?.id
      );

      expect(rendered).toEqual([
        "same-heading",
        "same-heading-2",
        "inline-code",
      ]);
      expect(compiled).toMatchObject({ ok: true });

      if (compiled.ok) {
        expect(compiled.headingIds.get("/ordinary")).toEqual(rendered);
      }
    })
);

it("locates unknown lore frontmatter keys", () => {
  const raw =
    "---\ntitle: Claims\ndescription: A description of the claims.\ngroup: idea\nterms: []\nsources: []\nunknown: true\n---\n\nA claim.";

  const parse = () => parseLorePage(".brain/resources/lore/claims.mdfx", raw);

  expect(parse).toThrow(/claims\.mdfx:7: Invalid frontmatter at `unknown`/u);
  expect(parse).toThrow(
    /`url`, `title`, `publisher`, `note`, and `accessed`.*`kind: recording`/u
  );
});

it("reports the sources field and filename when island bibliography decoding fails", () => {
  const raw = "---\nsources: invalid\n---\n\n<Sources />";

  expect(() =>
    renderBrainDocument(raw, "human", { sourcePath: "claims.mdfx" })
  ).toThrow(/claims\.mdfx:2: Invalid frontmatter at `sources`/u);
});

it.each([
  ["<Unregistered />", "UnknownTag"],
  ['<Ref target="relative" />', "BadProps"],
  ["Use {expression}.", "SvelteExpression"],
])("refuses to render %s with its original MDFX diagnostic", (body, code) => {
  const sourcePath = ".brain/areas/broken.mdfx";

  expect(() =>
    renderBrainDocument(`# Title\n\n${body}`, "human", { sourcePath })
  ).toThrow(new RegExp(`\\[${code}\\]`, "u"));
  expect(() =>
    renderBrainMarkdown(`# Title\n\n${body}`, "agent", { sourcePath })
  ).toThrow(/broken\.mdfx:3:\d+ .*Fix:/u);
});
