import { expect, it } from "vitest";

import {
  renderBrainDocument,
  renderBrainMarkdown,
} from "../scripts/component-registry.ts";
import { paragraphAnchors } from "../scripts/content-blocks.ts";
import { parseLorePage } from "../scripts/content-lib.ts";
import { renderMarkdownHtml } from "../scripts/markdown-html.ts";
import { stableHeadingIds } from "../scripts/stable-heading-ids.ts";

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

it("locates unknown lore frontmatter keys", () => {
  const raw =
    "---\ntitle: Claims\ndescription: A description of the claims.\ngroup: idea\nterms: []\nsources: []\nunknown: true\n---\n\nA claim.";

  expect(() => parseLorePage(".brain/resources/lore/claims.mdfx", raw)).toThrow(
    /claims\.mdfx:7: Invalid frontmatter at `unknown`/u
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
