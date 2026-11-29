import { expect, it } from "@effect/vitest";
import { compileWiki, htmlTokens } from "@rat-stack/lore/wiki-compiler";
import type { WikiSourcePage } from "@rat-stack/lore/wiki-compiler";
import { Effect, Schema } from "effect";

import {
  createComponentRegistry,
  renderSvxMarkdown,
} from "../scripts/component-registry.ts";
import {
  buildBlockIndex,
  paragraphAnchors,
} from "../scripts/content-blocks.ts";
import { buildError, ContentBuildError } from "../scripts/content-error.ts";
import {
  createRefComponent,
  extractBlockReferences,
  validateBlockReferences,
} from "../scripts/content-references.ts";
import { renderMarkdownHtml } from "../scripts/markdown-html.ts";
import { stableHeadingIds } from "../scripts/stable-heading-ids.ts";
import { parseContentMarkdown } from "../scripts/svx-ast.ts";

const source =
  "Verbatim **claim**. {#claim}\n\n- First item.\n- List claim. {#item}\n  - Nested claim.\n\nA [source link][proof]. {#linked}\n\n[proof]: https://example.com/proof";

const fixture = Effect.fn("fixture")(function* fixture() {
  const index = yield* buildBlockIndex([
    { rawText: source, routePath: "/lore/source", title: "Source page" },
  ]);

  return createComponentRegistry({ Ref: createRefComponent(index) });
});

const compilePage = (markdown: string) =>
  Effect.try({
    catch: (cause) => buildError("test compile", "fixture.svx", cause),
    try: () =>
      renderMarkdownHtml(markdown, {
        rehypePlugins: [paragraphAnchors(markdown)],
        sourcePath: "fixture.svx",
      }),
  });

it.effect(
  "missing pages and planted missing block IDs fail the build renderer",
  () =>
    Effect.gen(function* missingReferences() {
      const registry = yield* fixture();

      expect(() =>
        renderSvxMarkdown(
          '<Ref page="/lore/missing" id="claim"/>',
          "human",
          { sourcePath: "consumer.svx" },
          registry
        )
      ).toThrow("block reference");
      expect(() =>
        renderSvxMarkdown(
          '<Ref page="/lore/source" id="planted-missing"/>',
          "agent",
          { sourcePath: "consumer.svx" },
          registry
        )
      ).toThrow("block reference");
    })
);

it.effect(
  "human transclusion attribution resolves to a source block anchor",
  () =>
    Effect.gen(function* renderedTransclusion() {
      const registry = yield* fixture();

      const markdown = renderSvxMarkdown(
        '<Ref page="/lore/source" id="claim"/>',
        "human",
        { sourcePath: "consumer.svx" },
        registry
      );

      const embedded = yield* compilePage(markdown);
      const sourceHtml = yield* compilePage(source);

      const index = yield* buildBlockIndex([
        { rawText: source, routePath: "/lore/source", title: "Source page" },
      ]);

      expect(embedded).toContain('href="/lore/source#claim"');
      expect(sourceHtml).toContain('id="claim"');
      expect(embedded).toContain("from Source page");
      expect(embedded).toContain("Verbatim <strong>claim</strong>.");
      expect(
        index.get("/lore/source")?.blocks.some((block) => block.id === "claim")
      ).toBe(true);
    })
);

it.effect("agent Markdown embeds the block text and source link as mdast", () =>
  Effect.gen(function* agentTransclusion() {
    const registry = yield* fixture();

    const markdown = renderSvxMarkdown(
      '<Ref id="claim" page="/lore/source" />',
      "agent",
      {},
      registry
    );

    const root = parseContentMarkdown(markdown);

    expect(root.children).toMatchObject([
      {
        children: [
          { type: "text", value: "Verbatim " },
          { children: [{ type: "text", value: "claim" }], type: "strong" },
          { type: "text", value: "." },
        ],
        type: "paragraph",
      },
      {
        children: [
          {
            children: [{ type: "text", value: "from Source page" }],
            type: "link",
            url: "/lore/source#claim",
          },
        ],
        type: "paragraph",
      },
    ]);
    expect(markdown).not.toContain("{#");
  })
);

it.effect(
  "list refs retain nesting and page-local reference links retain their destinations",
  () =>
    Effect.gen(function* structuredTransclusion() {
      const registry = yield* fixture();

      const listMarkdown = renderSvxMarkdown(
        '<Ref page="/lore/source" id="item"/>',
        "agent",
        {},
        registry
      );

      const linkMarkdown = renderSvxMarkdown(
        '<Ref page="/lore/source" id="linked"/>',
        "agent",
        {},
        registry
      );

      expect(parseContentMarkdown(listMarkdown).children[0]).toMatchObject({
        children: [
          {
            children: [{ type: "paragraph" }, { type: "list" }],
            type: "listItem",
          },
        ],
        type: "list",
      });
      expect(linkMarkdown).toContain("https://example.com/proof");
    })
);

const refCount = Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 }));

const livePage = (routePath: string, text: string): WikiSourcePage => ({
  group: "wiki",
  id: routePath,
  routePath,
  sourcePath: `${routePath.slice(1)}.svx`,
  text,
  title: routePath,
  url: `https://ratstack.sh${routePath}`,
});

it.effect.prop(
  "every generated static block anchor resolves in the live compiler",
  { count: refCount, loose: Schema.Boolean },
  ({ count, loose }) =>
    Effect.gen(function* staticAnchorsResolve() {
      const page = livePage(
        "/claims",
        [
          "## Section",
          ...Array.from({ length: count }, () => "A **stable** paragraph."),
          `- One item.\n${loose ? "\n" : ""}- Another item.\n  - A nested item.`,
        ].join("\n\n")
      );

      const index = yield* buildBlockIndex([{ ...page, rawText: page.text }]);
      const blocks = index.get(page.routePath)?.blocks ?? [];

      expect(blocks.length).toBeGreaterThan(count);

      const reader = livePage(
        "/reads",
        blocks
          .map(
            ({ id }) =>
              `[Go to ${id}](/claims#${id})\n\n<Ref target="/claims#${id}" />`
          )
          .join("\n\n")
      );

      const result = yield* compileWiki({
        origin: "https://ratstack.sh",
        pages: [page, reader],
      });

      expect(result).toMatchObject({ ok: true, diagnostics: [] });

      if (result.ok) {
        expect(result.transclusions.map(({ target }) => target)).toEqual(
          blocks.map(({ id }) => id)
        );
      }
    })
);

it.effect.prop(
  "live heading IDs exactly match the static renderer",
  { count: refCount },
  ({ count }) =>
    Effect.gen(function* staticHeadings() {
      const heading = `## ![Logo ${count}](/logo.svg) Setup`;

      const text = [
        "Reserved anchor. {#setup}",
        "## 純粋",
        ...Array.from({ length: count }, () => heading),
        `> ${heading}`,
        `2. ${heading}`,
        "## An `inline code` sample",
        "Hard  \nbreak\n---",
        "## A<kbd>B</kbd>C",
        `## An unresolved footnote[^note-${count}]`,
      ].join("\n\n");

      const page = livePage("/headings", text);

      const rendered = yield* Effect.try({
        try: () =>
          renderMarkdownHtml(text, {
            sourcePath: page.sourcePath,
            rehypePlugins: [paragraphAnchors(text), stableHeadingIds],
          }),
        catch: (error) =>
          buildError("test heading IDs", page.sourcePath, error),
      });

      const ids = htmlTokens(rendered).flatMap(({ kind, name, attributes }) =>
        kind === "open" && /^h[1-6]$/u.test(name) && attributes.id !== undefined
          ? [attributes.id]
          : []
      );

      expect(ids).toHaveLength(count + 7);

      const unsupportedFootnote = yield* Effect.flip(
        Effect.try({
          try: () =>
            renderMarkdownHtml(
              `## A footnote[^note-${count}]\n\n[^note-${count}]: Footnote.`,
              { sourcePath: page.sourcePath, rehypePlugins: [stableHeadingIds] }
            ),
          catch: (failure) =>
            Schema.is(ContentBuildError)(failure)
              ? failure
              : buildError(
                  "test unsupported footnote",
                  page.sourcePath,
                  failure
                ),
        })
      );

      expect(Schema.is(ContentBuildError)(unsupportedFootnote)).toBe(true);
      expect(unsupportedFootnote).toMatchObject({
        stage: "markdown html",
        cause: {
          message:
            "Markdown footnoteReference nodes have no HTML rendering; rewrite the content without them",
        },
      });
      expect(new Set(ids).size).toBe(ids.length);

      const linked = livePage(
        "/reads",
        ids.map((id) => `[Heading](/headings#${id})`).join("\n\n")
      );

      const result = yield* compileWiki({
        origin: "https://ratstack.sh",
        knownRoutes: new Set(["/logo.svg"]),
        pages: [page, linked],
      });

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.headingIds.get(page.routePath)).toEqual(ids);
      }
    })
);

it.effect.prop(
  "the static build accepts rings and self quoting of independent blocks",
  { count: refCount },
  ({ count }) =>
    Effect.gen(function* independentBlockQuotes() {
      const pages = Array.from({ length: count }, (_, i) => ({
        routePath: `/claim-${i}`,
        sourcePath: `claim-${i}.svx`,
        title: `Claim ${i}`,
        rawText: `Claim ${i}. {#anchor}\n\n<Ref page="/claim-${(i + 1) % count}" id="anchor" />\n\n<Ref page="/claim-${i}" id="anchor" />`,
      }));

      const index = yield* buildBlockIndex(pages);

      expect(() => {
        validateBlockReferences(pages, index);
      }).not.toThrow();
    })
);

it.prop(
  "legacy Ref attributes keep unquoted, extra, and non-self-closing forms",
  { salt: refCount, absolute: Schema.Boolean },
  ({ salt, absolute }) => {
    const page = `${absolute ? "/" : ""}source-${salt}`;
    const id = `${salt}2ab`;

    expect(
      extractBlockReferences(`<Ref page=${page} id=${id} extra=value></Ref>`)
    ).toEqual([{ page, id }]);
  }
);

it("the site sees parser errors raised by Lore as its own ContentBuildError", () => {
  expect.assertions(2);

  try {
    parseContentMarkdown("---\ntitle: Unclosed\n", "example.svx");
  } catch (error) {
    expect(error).toBeInstanceOf(ContentBuildError);
    expect(Schema.is(ContentBuildError)(error)).toBe(true);
  }
});

it.effect("only actual source refs contribute backlink data", () =>
  Effect.sync(() => {
    expect(
      extractBlockReferences(
        '`<Ref page="/lore/code" id="code"/>`\n\n```svx\n<Ref page="/lore/code" id="code"/>\n```\n\n<Ref id="claim" page="/lore/source"/>'
      )
    ).toEqual([{ id: "claim", page: "/lore/source" }]);
  })
);
