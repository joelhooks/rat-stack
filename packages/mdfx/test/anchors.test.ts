import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Result, Schema } from "effect";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { expectTypeOf } from "vitest";

import {
  defineMdfxRegistry,
  inspectMdfx,
  mdfxPlainText,
  parseMdfx,
  rehypeMdfxEscape,
  remarkMdfx,
  svxToMdfx,
} from "../src/index.ts";
import type { MdfxDocument, PartialMdfxDocument } from "../src/index.ts";
import { ratStackMdfxRegistry as registry } from "../src/rat-stack.ts";

const sourcePath = "wiki-2b.svx";

const options = { registry, sourcePath };

it.effect.prop(
  "duplicate markers retain only the first ID and every extra marker diagnoses",
  {
    copies: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 20 }))
    ),
    stamp: Arbitrary.schema(Schema.Int),
  },
  ({ copies, stamp }) =>
    Effect.gen(function* inspectDuplicates() {
      const id = `claim-${stamp}`;

      const source = Array.from(
        { length: copies },
        (_, index) => `Block ${index}. {#${id}}`
      ).join("\n\n");

      const inspection = inspectMdfx(source, options);
      const { diagnostics } = inspection;
      expect(inspection.valid).toBe(false);
      const partial = inspection.valid ? undefined : inspection.partial;
      expect(diagnostics.map(({ code, line }) => ({ code, line }))).toEqual(
        Array.from({ length: copies - 1 }, (_, index) => ({
          code: "DuplicateAnchor",
          line: 2 * index + 3,
        }))
      );
      expect(
        partial?.root.children.map((node) =>
          node.type === "paragraph" ? node.data?.mdfxAnchor?.id : undefined
        )
      ).toEqual([id, ...Array.from({ length: copies - 1 })]);

      expect(partial?.root.children).toMatchObject(
        Array.from({ length: copies }, (_, index) => ({
          type: "paragraph",
          children: [{ value: `Block ${index}.` }],
        }))
      );

      const strict = yield* Effect.flip(parseMdfx(source, options));
      expect(strict.diagnostics).toEqual(diagnostics);
    })
);

it("keeps partial documents out of publishing APIs", () => {
  expectTypeOf<PartialMdfxDocument>().not.toExtend<MdfxDocument>();
  expectTypeOf<MdfxDocument>().toExtend<Parameters<typeof mdfxPlainText>[0]>();
});

const svelte = unified()
  .use(remarkParse)
  .use(remarkMdfx, { ...options, emit: "svelte" });

const generatedId = Arbitrary.schema(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z][\w-]{0,18}$/u))
);

const generatedWords = Arbitrary.schema(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z]{1,14}$/u))
);

const beforeMarker = Arbitrary.schema(Schema.Literals(["", " ", "   ", "\t"]));

const quoteAtDepth = (body: string, depth: number) =>
  depth === 0
    ? body
    : body
        .split("\n")
        .map((line) => `${"> ".repeat(depth)}${line}`)
        .join("\n");

const fragmentKinds = Schema.Literals([
  "prose",
  "anchor",
  "badAnchor",
  "ref",
  "badProps",
  "expression",
]);

const trailingSpace = Arbitrary.schema(
  Schema.Array(
    Schema.Literals([
      " ",
      "\t",
      "\u00A0",
      "\f",
      "\v",
      "\u2000",
      "\u2009",
      "\u200A",
    ])
  ).check(Schema.isMaxLength(5))
);

it.effect.prop(
  "strict parsing and inspection agree on generated documents",
  {
    chunks: Arbitrary.schema(
      Schema.Array(fragmentKinds).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(12)
      )
    ),
    id: generatedId,
    bom: Arbitrary.schema(Schema.Boolean),
    frontmatter: Arbitrary.schema(
      Schema.Literals([
        "",
        "---\ntitle: Example\n---\n\n",
        "---\nunfinished: {\n---\n\n",
      ])
    ),
    depth: Arbitrary.schema(Schema.Literals([0, 1, 2, 3])),
  },
  ({ chunks, id, bom, frontmatter, depth }) =>
    Effect.gen(function* inspectFragments() {
      const fragments = {
        prose: "An [ordinary page](/example).",
        anchor: `Claim. {#${id}}`,
        badAnchor: "Claim. {#1wrong}",
        ref: '<Ref target="#Root_1" />',
        badProps: '<Ref target="relative" />',
        expression: "{#if ready}not Markdown{/if}",
      };

      const body = quoteAtDepth(
        chunks.map((kind) => fragments[kind]).join("\n\n"),
        depth
      );

      const source = `${bom ? "\uFEFF" : ""}${frontmatter}${body}`;
      const inspection = inspectMdfx(source, options);
      const strict = yield* Effect.result(parseMdfx(source, options));

      if (Result.isFailure(strict)) {
        expect(inspection).toMatchObject({
          valid: false,
          diagnostics: strict.failure.diagnostics,
        });

        if (!inspection.valid) {
          expect(inspection.partial !== undefined).toBe(
            inspection.diagnostics.every(
              ({ code }) => code === "DuplicateAnchor"
            )
          );
        }
      } else {
        expect(inspection).toEqual({
          valid: true,
          document: strict.success,
          diagnostics: [],
        });
      }
    })
);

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
    id: generatedId,
    word: generatedWords,
    tail: generatedWords,
    whitespace: beforeMarker,
    trailing: trailingSpace,
    nestedDepth: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
    ),
    lineBreak: Arbitrary.schema(Schema.Literals(["\n", "\r\n"])),
    bom: Arbitrary.schema(Schema.Boolean),
  },
  ({
    block,
    id,
    word,
    tail,
    whitespace,
    trailing,
    nestedDepth,
    lineBreak,
    bom,
  }) =>
    Effect.gen(function* checksAnchoredBlocks() {
      const label = `A **${word}** and \`${tail}\`.`;
      const prose = `Another line with [${word}](/lore/example).`;

      const prefix = [
        `${bom ? "\uFEFF" : ""}---`,
        `title: "${word}"`,
        "---",
        "",
      ];

      const input = [
        ...prefix,
        "<AgentPointer />",
        "",
        quoteAtDepth(
          layout(label, prose, `${whitespace}{#${id}}${trailing.join("")}`)[
            block
          ],
          nestedDepth
        ),
      ]
        .join("\n")
        .replaceAll("\n", lineBreak);

      const plain = quoteAtDepth(
        layout(label, prose, "")[block],
        nestedDepth
      ).replaceAll("\n", lineBreak);

      const content = yield* parseMdfx(input, options);
      const clean = yield* parseMdfx(plain, options);

      const findOwner = (root: typeof content.root) => {
        let node = root.children.at(-1);

        while (node?.type === "blockquote") {
          [node] = node.children;
        }

        return node?.type === "list" ? node.children[0] : node;
      };

      expect(content.frontmatter.title).toBe(word);
      const owner = findOwner(content.root);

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
      expect(findOwner(emitted)).toMatchObject({
        data: { hProperties: { id } },
      });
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
        `${word} {#9bad}`,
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

it("does not emit Svelte markup or convert source with malformed or misplaced anchors", () => {
  for (const source of [
    "A {#one} {#two}",
    "A {#9bad}",
    "| Header |\n| --- |\n| A {#cell} |",
    "*A {#emphasis}*",
    "[A {#label}](/page)",
    "<div>HTML {#raw}</div>",
  ]) {
    const tree = svelte.parse(source);
    const original = structuredClone(tree);
    expect(() => svelte.runSync(tree, source)).toThrow(/BadAnchor/u);
    expect(tree).toEqual(original);
    expect(svxToMdfx(source, options)).toMatchObject({
      changes: [],
      output: source,
      unconvertible: [{ code: "BadAnchor" }],
    });
  }
});

it("rejects duplicate anchors before modifying a Svelte AST", () => {
  const source = "A {#same}\n\nB {#same}";
  const tree = svelte.parse(source);
  const original = structuredClone(tree);

  expect(() => svelte.runSync(tree, source)).toThrow(/DuplicateAnchor/u);
  expect(tree).toEqual(original);
});

it.effect("keeps BOM offsets with and without frontmatter", () =>
  Effect.gen(function* bomCoordinates() {
    const source = "\uFEFF{#A_1}";
    const document = yield* parseMdfx(source, options);
    expect(document.root.children).toMatchObject([
      {
        type: "paragraph",
        data: { mdfxAnchor: { id: "A_1" } },
        position: { start: { line: 1, column: 2 } },
        children: [{ type: "text", value: "" }],
      },
    ]);

    for (const [invalid, line, column] of [
      ["\uFEFFA {#9bad}", 1, 4],
      ["\uFEFF---\r\ntitle: Body\r\n---\r\n\r\nA {#9bad}", 5, 3],
    ] as const) {
      const error = yield* Effect.flip(parseMdfx(invalid, options));
      expect(error.diagnostics).toMatchObject([
        { code: "BadAnchor", line, column },
      ]);
    }
  })
);

it.effect(
  "rejects an anchor on an alert label but preserves anchors in its body",
  () =>
    Effect.gen(function* alertAnchorOwners() {
      const invalid = yield* Effect.flip(
        parseMdfx("> [!NOTE] {#label}", options)
      );

      expect(invalid.diagnostics).toMatchObject([
        { code: "BadAnchor", line: 1, column: 11 },
      ]);
      expect(invalid.diagnostics[0]?.message).toContain(
        "Fix: move the anchor to a paragraph in the alert body"
      );
      const body = yield* parseMdfx("> [!NOTE]\n> Body. {#Body_1}", options);
      expect(body.root.children).toMatchObject([
        {
          type: "mdfxCallout",
          children: [
            {
              type: "paragraph",
              data: { hProperties: { id: "Body_1" } },
              children: [{ value: "Body." }],
            },
          ],
        },
      ]);
    })
);

it.effect(
  "assigns the first list paragraph to the item and later paragraphs to themselves",
  () =>
    Effect.gen(function* listOwners() {
      const source =
        "- Tight item\n  {#Item_1}\n  - Nested\n\n---\n\n- Loose item{#if}\n\n  Second paragraph\t {#Later_2}\n\n## Heading {#Section_3} ##";

      const { root } = yield* parseMdfx(source, options);
      const [tight, , loose, heading] = root.children;
      expect(tight).toMatchObject({
        type: "list",
        children: [
          {
            data: { hProperties: { id: "Item_1" } },
            children: [
              { type: "paragraph", children: [{ value: "Tight item" }] },
              { type: "list" },
            ],
          },
        ],
      });
      expect(loose).toMatchObject({
        children: [
          {
            data: { hProperties: { id: "if" } },
            children: [
              { type: "paragraph", children: [{ value: "Loose item" }] },
              {
                type: "paragraph",
                data: { hProperties: { id: "Later_2" } },
                children: [{ value: "Second paragraph" }],
              },
            ],
          },
        ],
      });
      expect(heading).toMatchObject({
        data: { hProperties: { id: "Section_3" } },
        children: [{ value: "Heading" }],
      });
    })
);

it.effect(
  "preserves nested Ref decoding inside an alert and a quoted list",
  () =>
    Effect.gen(function* nestedRefContainers() {
      const tag = '<Ref target="#Claim_1" />';

      const matches = {
        type: "mdfxComponent",
        name: "Ref",
        props: { target: "#Claim_1" },
      };

      const alert = yield* parseMdfx(`> [!NOTE]\n>\n> ${tag}`, options);
      expect(alert.root.children).toMatchObject([
        { type: "mdfxCallout", children: [matches] },
      ]);

      const quote = yield* parseMdfx(
        `> - Claim {#Claim_1}\n>\n>   ${tag}`,
        options
      );

      expect(quote.root.children).toMatchObject([
        {
          type: "blockquote",
          children: [
            {
              type: "list",
              children: [
                {
                  data: { mdfxAnchor: { id: "Claim_1" } },
                  children: [{ type: "paragraph" }, matches],
                },
              ],
            },
          ],
        },
      ]);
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

      for (const example of ["~~~md\n{#literal}\n~~~", "    {#literal}"]) {
        const literal = yield* parseMdfx(example, options);
        expect(literal.root.children).toMatchObject([
          { type: "code", value: "{#literal}" },
        ]);
      }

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
    children: "none";
    placement: "nested";
    props: typeof Schema.String;
  }>().toExtend<Parameters<typeof defineMdfxRegistry>[0][string]>();

  expectTypeOf<{
    children: "markdown";
    placement: "nested";
    props: typeof Schema.String;
  }>().not.toExtend<Parameters<typeof defineMdfxRegistry>[0][string]>();
});

it("rejects a nested component with Markdown children at the runtime registry boundary", () => {
  expect(() =>
    defineMdfxRegistry({
      Panel: {
        children: "markdown",
        // @ts-expect-error -- Exercise invalid input from an untyped host.
        placement: "nested",
        props: Schema.Struct({}),
      },
    })
  ).toThrow(/Nested placement requires a childless component/u);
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

      if (container === "listItem") {
        expect(owner).toMatchObject({
          data: { mdfxAnchor: { id: "claim-7" } },
        });
      }

      const projected = yield* parseMdfx(mdfxPlainText(parsed), options);
      const topLevel = yield* parseMdfx(`<Ref target="${target}" />`, options);
      const plain = yield* parseMdfx(mdfxPlainText(topLevel), options);
      const [projectedBlock] = projected.root.children;

      const projectedOwner =
        projectedBlock?.type === "list"
          ? projectedBlock.children[0]
          : projectedBlock;

      expect(
        projectedOwner?.type === "listItem" ||
          projectedOwner?.type === "blockquote"
          ? projectedOwner.children.at(-1)
          : undefined
      ).toMatchObject({
        type: "paragraph",
        children: [{ type: "text", value: target }],
      });
      expect(plain.root.children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "text", value: target }],
      });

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
