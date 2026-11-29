import { expect, it } from "vitest";

import {
  renderBrainDocument,
  renderBrainMarkdown,
} from "../scripts/component-registry.ts";
import { paragraphAnchors } from "../scripts/content-blocks.ts";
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
