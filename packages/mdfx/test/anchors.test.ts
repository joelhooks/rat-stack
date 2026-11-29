import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { expectTypeOf } from "vitest";

import type { defineMdfxRegistry } from "../src/index.ts";
import {
  mdfxPlainText,
  parseMdfx,
  rehypeMdfxEscape,
  remarkMdfx,
  svxToMdfx,
} from "../src/index.ts";
import { ratStackMdfxRegistry as registry } from "../src/rat-stack.ts";

const sourcePath = "wiki-2b.svx";

const options = { registry, sourcePath };

const svelte = unified()
  .use(remarkParse)
  .use(remarkMdfx, { ...options, emit: "svelte" });

const layout = (label: string, body: string, marker: string) => ({
  heading: `## ${label}${marker}`,
  paragraph: `${label}\n${body}${marker}`,
  listItem: `- ${label}\n  ${body}${marker}`,
});

it.effect.prop(
  "generated headings, paragraphs and items keep a typed id but omit markers from prose",
  {
    block: Arbitrary.schema(
      Schema.Literals(["heading", "paragraph", "listItem"])
    ),
    stamp: Arbitrary.schema(Schema.Int),
    lineBreak: Arbitrary.schema(Schema.Literals(["\n", "\r\n"])),
  },
  ({ block, stamp, lineBreak }) =>
    Effect.gen(function* checksAnchoredBlocks() {
      const id = `claim-${stamp}`;
      const label = `A **claim** about ${stamp}.`;
      const prose = "Another line with an [example](/lore/example).";

      const input = [
        "<AgentPointer />",
        "",
        layout(label, prose, ` {#${id}}`)[block],
      ]
        .join("\n")
        .replaceAll("\n", lineBreak);

      const plain = layout(label, prose, "")[block].replaceAll("\n", lineBreak);
      const content = yield* parseMdfx(input, options);
      const clean = yield* parseMdfx(plain, options);
      const blockNode = content.root.children.at(-1);

      const owner =
        blockNode?.type === "list" ? blockNode.children[0] : blockNode;

      expect(owner).toMatchObject({
        type: block,
        data: { mdfxAnchor: { id }, hProperties: { id } },
      });
      expect(mdfxPlainText(content)).toBe(mdfxPlainText(clean));
      expect(svxToMdfx(input, options)).toEqual({
        changes: [],
        output: input,
        unconvertible: [],
      });
      const emitted = svelte.runSync(svelte.parse(input), input);
      const emittedOwner = emitted.children.at(-1);
      expect(
        emittedOwner?.type === "list" ? emittedOwner.children[0] : emittedOwner
      ).toMatchObject({ data: { hProperties: { id } } });
      expect(JSON.stringify(emitted)).not.toContain("{#");
    })
);

it.effect.prop(
  "invalid and duplicate markers point at the original UTF-16 column",
  {
    index: Arbitrary.schema(Schema.Int),
    lineBreak: Arbitrary.schema(Schema.Literals(["\n", "\r\n"])),
  },
  ({ index, lineBreak }) =>
    Effect.gen(function* checksBadAnchors() {
      const word = `𐐀${index}`;

      const lines = [
        "<AgentPointer />",
        "",
        `${word} {#claim}`,
        "",
        `${word} {#claim}`,
        "",
        `${word} {#bad_id}`,
        "",
        `${word} {#claim-2} middle`,
        "",
        "{#if visible}",
        "",
        "{/if}",
      ];

      const failure = yield* Effect.flip(
        parseMdfx(lines.join(lineBreak), options)
      );

      const column = word.length + 2;
      expect(
        failure.diagnostics.map(({ code, line, column: at }) => [
          code,
          line,
          at,
        ])
      ).toEqual([
        ["DuplicateAnchor", 5, column],
        ["BadAnchor", 7, column],
        ["BadAnchor", 9, column],
        ["SvelteExpression", 11, 1],
        ["SvelteExpression", 13, 1],
      ]);

      for (const { message } of failure.diagnostics) {
        expect(message).toMatch(/\. .+\. Fix: .+\.$/u);
      }
    })
);

it.effect(
  "keeps code examples literal, and does not emit a live brace from their spelling",
  () =>
    Effect.gen(function* literalAnchorExamples() {
      const input =
        "Try `{#claim}`.\n\n```md\nParagraph {#other}\n```\n\nActual claim. {#claim}";

      const parsed = yield* parseMdfx(input, options);
      expect(mdfxPlainText(parsed)).toBe(
        "Try `{#claim}`.\n\n```md\nParagraph {#other}\n```\n\nActual claim.\n"
      );
      const emitted = svelte.runSync(svelte.parse(input), input);
      expect(JSON.stringify(emitted)).not.toContain("{#");

      const escaped = {
        type: "root",
        children: [
          {
            type: "element",
            properties: { id: "claim" },
            children: [{ type: "text", value: "{#example}" }],
          },
        ],
      };

      rehypeMdfxEscape()(escaped);
      expect(escaped.children[0]).toEqual({
        type: "element",
        properties: { id: "claim" },
        children: [{ type: "raw", value: "&#123;#example&#125;" }],
      });
    })
);

it.effect.prop(
  "Ref forms preserve the exact Wiki 2B acceptance rules and project a readable target",
  {
    index: Arbitrary.schema(Schema.Int),
  },
  ({ index }) =>
    Effect.gen(function* checksRefTargets() {
      const page = `/lore/source-${index}`;
      const id = `Claim_${index}`;

      const accepted = [
        [`target="${page}"`, page],
        [`target="${page}#${id}"`, `${page}#${id}`],
        [`target="#${id}"`, `#${id}`],
        [`page="${page}" id="${id}"`, `${page}#${id}`],
      ];

      for (const [attributes, target] of accepted) {
        const document = yield* parseMdfx(`<Ref ${attributes} />`, options);
        const projection = yield* parseMdfx(mdfxPlainText(document), options);
        const [paragraph] = projection.root.children;
        expect(paragraph).toMatchObject({
          type: "paragraph",
          children: [{ type: "text", value: target }],
        });
      }

      for (const attributes of [
        `page="${page}"`,
        `page="relative" id="${id}"`,
        `target="relative#${id}"`,
        `target="${page}#7bad"`,
        `target="${page}#bad#again"`,
        `target="${page}" page="${page}" id="${id}"`,
        `target=""`,
      ]) {
        const error = yield* Effect.flip(
          parseMdfx(`<Ref ${attributes} />`, options)
        );

        expect(error.diagnostics[0]).toMatchObject({
          code: "BadProps",
          line: 1,
          column: 1,
        });
      }
    })
);

it("makes nested placement a type error for components that accept Markdown children", () => {
  expectTypeOf<{
    children: "markdown";
    placement: "nested";
    props: typeof Schema.String;
  }>().not.toExtend<Parameters<typeof defineMdfxRegistry>[0][string]>();
});

const nestedBlocks = (tag: string) => ({
  listItem: `- Claim 0. {#claim-7}\n\n  ${tag}`,
  blockquote: `> A quote\n>\n> ${tag}`,
});

it.effect.prop(
  "only self-closing, opted-in components can be standalone inside a list item or blockquote",
  {
    container: Arbitrary.schema(Schema.Literals(["listItem", "blockquote"])),
    stamp: Arbitrary.schema(Schema.Int),
  },
  ({ container, stamp }) =>
    Effect.gen(function* checksNestedPlacement() {
      const target = `/p-${stamp}#claim-7`;
      const input = nestedBlocks(`<Ref target="${target}" />`)[container];
      const parsed = yield* parseMdfx(input, options);
      const [root] = parsed.root.children;
      const owner = root?.type === "list" ? root.children[0] : root;

      const reference =
        owner?.type === "listItem" || owner?.type === "blockquote"
          ? owner.children.at(-1)
          : undefined;

      expect(reference).toMatchObject({
        type: "mdfxComponent",
        name: "Ref",
        props: { target },
        position: { start: { line: 3, column: 3 } },
      });
      expect(mdfxPlainText(parsed)).toContain(target);

      for (const tag of [
        "<AgentPointer />",
        `Read <Ref target="${target}" />`,
        `<Ref target="${target}">\n\n  </Ref>`,
      ]) {
        const error = yield* Effect.flip(
          parseMdfx(nestedBlocks(tag)[container], options)
        );

        expect(
          error.diagnostics.some(
            ({ code, line }) => code === "InlineComponent" && line === 3
          )
        ).toBe(true);
      }

      const badProps = yield* Effect.flip(
        parseMdfx(nestedBlocks('<Ref target="relative" />')[container], options)
      );

      expect(
        badProps.diagnostics.every(
          ({ code, line, column }) =>
            code === "BadProps" && line === 3 && column === 3
        )
      ).toBe(true);
    })
);

it.effect("parses Wiki 2B's standalone claim and local reference", () =>
  Effect.gen(function* preservesWikiFixture() {
    const input = 'A standalone claim. {#claim}\n\n<Ref target="#claim" />';
    const parsed = yield* parseMdfx(input, options);
    expect(parsed.root.children).toMatchObject([
      {
        type: "paragraph",
        data: { mdfxAnchor: { id: "claim" } },
        children: [{ type: "text", value: "A standalone claim." }],
      },
      { type: "mdfxComponent", name: "Ref", props: { target: "#claim" } },
    ]);
  })
);
