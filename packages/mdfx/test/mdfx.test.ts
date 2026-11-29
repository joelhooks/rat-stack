import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

import {
  defineMdfxRegistry,
  mdfxPlainText,
  mdfxRegistryFromSvelte,
  parseMdfx,
  remarkMdfx,
  svxToMdfx,
} from "../src/index.ts";
import type { MdfxBindings } from "../src/index.ts";

const registry = defineMdfxRegistry({
  Panel: { children: "markdown", props: Schema.Struct({}) },
  Stat: {
    children: "none",
    props: Schema.Struct({
      label: Schema.String,
      count: Schema.FiniteFromString,
    }),
    text: ({ label, count }) => `${label}-${count}`,
  },
});

const options = { registry, sourcePath: "guide.svx" };

const markdown = unified().use(remarkParse).use(remarkStringify);

const suffixes = Arbitrary.schema(
  Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 9999 }))
  ).check(Schema.isMinLength(1), Schema.isMaxLength(6))
);

it.effect.prop(
  "preserves generated prose through nested Markdown and plain projection",
  [suffixes],
  ([rows]) =>
    Effect.gen(function* preservesProse() {
      const blocks = rows.map((n) =>
        [
          `## Heading-${n}`,
          "<Panel>",
          `Prose-${n}`,
          "",
          "> [!TIP]",
          `> - Notice-${n}`,
          "",
          `\`Literal-${n}\``,
          `<Stat label="Projection" count="${n}" />`,
          "</Panel>",
          `After-${n}`,
        ].join("\n")
      );

      const document = yield* parseMdfx(blocks.join("\n\n"), options);
      const projected = mdfxPlainText(document);
      expect(
        projected.match(
          /(?:Heading|Prose|Notice|Literal|Projection|After)-\d+/gu
        )
      ).toEqual(
        rows.flatMap((n) =>
          ["Heading", "Prose", "Notice", "Literal", "Projection", "After"].map(
            (word) => `${word}-${n}`
          )
        )
      );
      expect(projected.split("> **Tip:**")).toHaveLength(rows.length + 1);
      expect(projected).not.toContain("<Panel>");

      return true;
    })
);

it.prop(
  "makes lossless placeholder edits once, regardless of existing code spans",
  [suffixes],
  ([rows]) => {
    const source = `${rows
      .map(
        (n) =>
          `Line-${n}: <State${n}><Id${n}> and \`<Already${n}>\`<Token${n}>.\r\n`
      )
      .join("")}\r\n<Panel>\r\n</Panel>\r\n`;

    const first = svxToMdfx(source, options);
    const second = svxToMdfx(first.output, options);
    expect(first.changes).toHaveLength(rows.length * 2);
    expect(first.unconvertible).toEqual([]);
    expect(second).toEqual({
      changes: [],
      output: first.output,
      unconvertible: [],
    });
    expect(first.output).toContain("<Panel>\r\n</Panel>\r\n");
    const root = markdown.parse(first.output);

    const spans = root.children.flatMap((node) =>
      node.type === "paragraph"
        ? node.children.flatMap((child) =>
            child.type === "inlineCode" ? [child.value] : []
          )
        : []
    );

    expect(spans).toEqual(
      rows.flatMap((n) => [
        `<State${n}><Id${n}>`,
        `<Already${n}>`,
        `<Token${n}>`,
      ])
    );

    return true;
  }
);

it.effect(
  "parses all five alert tones, GFM, YAML and decoded component props",
  () =>
    Effect.gen(function* parsesDocument() {
      const tones = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"];

      const source = [
        "---",
        "title: Docs 📖",
        "published: false",
        "---",
        ...tones.map((tone) => `> [!${tone}]\r\n> **Body**\r\n`),
        "  <Stat label='total' count=\"2\" />  ",
        "",
        "| Name | Count |",
        "| --- | --- |",
        "| items | 2 |",
        "",
        "- [x] done",
        "",
        "> \\[!NOTE]",
        "> Escaped",
        "",
        "> Ordinary quote",
      ].join("\r\n");

      const document = yield* parseMdfx(source, options);
      expect(document.frontmatter).toEqual({
        published: false,
        title: "Docs 📖",
      });
      expect(document.root.children.map((node) => node.type)).toEqual([
        ...tones.map(() => "mdfxCallout"),
        "mdfxComponent",
        "table",
        "list",
        "blockquote",
        "blockquote",
      ]);
      expect(
        document.root.children
          .slice(0, tones.length)
          .map((node) => (node.type === "mdfxCallout" ? node.tone : ""))
      ).toEqual(tones.map((tone) => tone.toLowerCase()));
      expect(document.root.children[5]).toMatchObject({
        name: "Stat",
        props: { count: 2, label: "total" },
        position: { start: { column: 3, offset: source.indexOf("<Stat") } },
      });
      expect(mdfxPlainText(document)).toContain("total-2");
    })
);

it.effect(
  "reports independent errors at their original lines and names the rejected Schema paths",
  () =>
    Effect.gen(function* collectsErrors() {
      const source = [
        "---",
        "title: [Broken",
        "---",
        "<Missing />",
        "Put <Panel /> here.",
        "A <Word> in prose.",
        '<script>let x = "<Unchanged>";</script>',
        "<style>",
        "</style>",
        "{#if ready}",
        "{#each jobs as job}",
        "{@html body}",
        "{value}",
        '<Stat count="wrong" extra="unexpected" />',
        "<Stat count={42} />",
        "</Panel>",
        '<Stat label="count" count="3">',
        "Unexpected content.",
        "</Stat>",
        "<Panel>",
        "",
        "`<script> {safe} <NoSuch />`",
        "",
        "~~~svx",
        "<style> {safe} <NoSuch />",
        "~~~",
      ].join("\r\n");

      const failure = yield* Effect.flip(parseMdfx(source, options));
      expect(
        failure.diagnostics
          .filter(({ code }) => code !== "BadProps")
          .map(({ line, code }) => [line, code])
      ).toEqual([
        [2, "BadFrontmatter"],
        [4, "UnknownTag"],
        [5, "InlineComponent"],
        [6, "Placeholder"],
        [7, "ForbiddenTag"],
        [7, "ForbiddenTag"],
        [8, "ForbiddenTag"],
        [9, "ForbiddenTag"],
        [10, "SvelteExpression"],
        [11, "SvelteExpression"],
        [12, "SvelteExpression"],
        [13, "SvelteExpression"],
        [15, "BadTag"],
        [16, "UnmatchedTag"],
        [17, "UnexpectedChildren"],
        [20, "UnmatchedTag"],
      ]);
      expect(
        failure.diagnostics
          .filter(({ code }) => code === "BadProps")
          .map(({ line, schemaPath }) => [line, schemaPath])
      ).toEqual([
        [14, ["extra"]],
        [14, ["label"]],
        [14, ["count"]],
      ]);

      for (const entry of failure.diagnostics) {
        expect(entry.sourcePath).toBe("guide.svx");
        expect(entry.message).toMatch(/^.+\. .+\. Fix: .+\.$/u);
      }

      expect(failure.message).toContain("guide.svx:5:5 [InlineComponent]");
      expect(failure.message).toContain("Fix: put it on its own line");
      expect(failure.message).toContain(
        "Fix: wrap the placeholder in backticks"
      );
    })
);

it("leaves literals, titles, destinations, script bodies and registered tags alone", () => {
  const source = [
    "---",
    'title: "A <Title>"',
    "---",
    "<!--",
    "<Untouched />",
    "{noChange}",
    "-->",
    "",
    '[Link](<Destination> "A <Title>")',
    "",
    "    <Code> {literal}",
    "",
    "<Panel>",
    "Before <Actual>.",
    "</Panel>",
    "",
    '<script>let x = "A <Unchanged>";</script>',
    "{before(<AlsoUnchanged>)}",
    "After <Another>.",
  ].join("\n");

  const result = svxToMdfx(source, options);
  expect(result.output).toBe(
    source.replace("<Actual>", "`<Actual>`").replace("<Another>", "`<Another>`")
  );
  expect(result.changes.map(({ line }) => line)).toEqual([14, 19]);
  expect(result.unconvertible.map(({ code, line }) => [code, line])).toEqual([
    ["ForbiddenTag", 17],
    ["ForbiddenTag", 17],
    ["SvelteExpression", 18],
    ["Placeholder", 18],
  ]);
});

it.effect(
  "round trips escaped component markup through the Svelte emit mode",
  () =>
    Effect.gen(function* roundTripsSvelteMarkup() {
      const hostRegistry = mdfxRegistryFromSvelte([
        { name: "Typed", props: Schema.Struct({ value: Schema.String }) },
        { name: "Loose" },
      ]);

      const source =
        "<Typed value='&quot; &amp; &lt;script&gt; {expression}'>\n**A child**\n<Loose Custom=\"free\" />\n</Typed>\n";

      const host = unified()
        .use(remarkParse)
        .use(remarkMdfx, { registry: hostRegistry, emit: "svelte" })
        .use(remarkStringify);

      const emitted = String(
        host.processSync({ path: "example.mdfx", value: source })
      );

      expect(emitted).toContain(
        '<Typed value="&quot; &amp; &lt;script&gt; &#123;expression&#125;">'
      );
      expect(emitted).toContain("**A child**");
      expect(emitted).toContain('<Loose Custom="free" />');
      expect(emitted).toContain("</Typed>");

      const document = yield* parseMdfx(emitted, {
        registry: hostRegistry,
        sourcePath: "roundtrip.mdfx",
      });

      expect(document.root.children).toMatchObject([
        {
          children: [
            { type: "paragraph" },
            { name: "Loose", props: { Custom: "free" }, type: "mdfxComponent" },
          ],
          name: "Typed",
          props: { value: '" & <script> {expression}' },
          type: "mdfxComponent",
        },
      ]);
      expect(() =>
        host.processSync({ path: "a.mdfx", value: "<Typed />\n<Unknown />" })
      ).toThrow(/a\.mdfx:1:1 \[BadProps\][\s\S]*a\.mdfx:2:1 \[UnknownTag\]/u);
    })
);

it("keeps escaped braces literal in native HTML and refuses script tags inside raw blocks", () => {
  const host = unified()
    .use(remarkParse)
    .use(remarkMdfx, { registry, emit: "svelte" })
    .use(remarkStringify);

  expect(
    String(host.processSync('<span data-text="\\{name}">literal</span>'))
  ).toContain("&#123;name&#125;");
  expect(() =>
    host.processSync("<div>\n\\<script>doNotRun(); //\\</script>\n</div>")
  ).toThrow(/\[ForbiddenTag\]/u);
});

it.effect("closes a component directly after a raw CommonMark HTML block", () =>
  Effect.gen(function* closesAfterHtml() {
    const source =
      "<Panel>\n<figure>\n<figcaption>A figure</figcaption>\n</figure>\n</Panel>\nAfter.";

    const document = yield* parseMdfx(source, options);

    expect(document.root.children).toMatchObject([
      {
        name: "Panel",
        children: [
          {
            type: "html",
            value: "<figure>\n<figcaption>A figure</figcaption>\n</figure>",
          },
        ],
      },
      { type: "paragraph", children: [{ value: "After." }] },
    ]);
  })
);

it("checks renderer coverage and preserves the decoded prop types", () => {
  const bindings = {
    Panel: (_props, children) => children.length.toString(),
    Stat: ({ count, label }) => `${label}: ${count.toFixed(2)}`,
  } satisfies MdfxBindings<typeof registry, string>;

  expect(bindings.Stat({ count: 3, label: "Total" })).toBe("Total: 3.00");

  // @ts-expect-error -- A renderer cannot bind only a subset of the registry.
  const incomplete: MdfxBindings<typeof registry, string> = {
    Panel: bindings.Panel,
  };

  expect(incomplete.Panel({}, [])).toBe("0");
});
