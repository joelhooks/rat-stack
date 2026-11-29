import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Result, Schema } from "effect";
import type { Root, RootContent } from "mdast";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

import {
  defineMdfxRegistry,
  mdfxPlainText,
  MdfxDiagnostics,
  parseMdfx,
  rehypeMdfxEscape,
  remarkMdfx,
  svxToMdfx,
} from "../src/index.ts";

const registry = defineMdfxRegistry({
  Panel: {
    props: Schema.Struct({ label: Schema.optionalKey(Schema.String) }),
    children: "markdown",
  },
});

const options = { registry, sourcePath: "generated.mdfx" };

const host = unified()
  .use(remarkParse)
  .use(remarkMdfx, { registry, emit: "svelte" });

const stringify = unified().use(remarkStringify);

const braces = Schema.Literals([
  "{token}",
  "\\{token\\}",
  "&#123;token&#125;",
  "{",
  "}",
]);

const position = Schema.Literals([
  "linkUrl",
  "definitionUrl",
  "linkTitle",
  "imageAlt",
  "referenceAlt",
  "imageTitle",
  "definitionTitle",
]);

const fields = (value: string) => ({
  linkUrl: `[Link](/path/${value})`,
  definitionUrl: `[Link][ref]\n\n[ref]: /path/${value}`,
  linkTitle: `[Link](/path "${value}")`,
  imageAlt: `![an image ${value}](/image.png)`,
  referenceAlt: `![an image ${value}][img]\n\n[img]: /image.png`,
  imageTitle: `![image](/image.png "${value}")`,
  definitionTitle: `[Link][ref]\n\n[ref]: /path "${value}"`,
});

const jsonStrings = (tree: Root): string[] =>
  Array.from(
    JSON.stringify(tree).matchAll(/"(?:[^"\\]|\\.)*"/gu),
    ([value]) => value
  );

it.prop(
  "Svelte emission refuses braces in rendered attributes and leaves no raw braces in any emitted string",
  {
    channel: Arbitrary.schema(position),
    brace: Arbitrary.schema(braces),
    stamp: Arbitrary.schema(Schema.Int),
  },
  ({ channel, brace, stamp }) => {
    const unsafe = fields(brace)[channel];
    expect(() => host.runSync(host.parse(unsafe), unsafe)).toThrow(
      /\[SvelteExpression\]/u
    );

    const prose = [
      `<Panel label="${stamp} {label}">`,
      `Before \\{literal\\} R&D and a < b with \`{code}\`.`,
      `\n\`\`\`text\n{fenced + ${stamp}}\n\`\`\``,
      `[Link][ref&#123;safe&#125;]`,
      `[ref&#123;safe&#125;]: /example/%7B${stamp}%7D "plain title"`,
      "</Panel>",
    ].join("\n\n");

    const emitted = host.runSync(host.parse(prose), prose);
    expect(jsonStrings(emitted).filter((value) => /[{}]/u.test(value))).toEqual(
      []
    );
    expect(
      jsonStrings(emitted).some((value) => value.includes("R&D and a < b"))
    ).toBe(true);
    expect(stringify.stringify(emitted)).toContain("&#123;literal&#125;");
  }
);

const context = Schema.Literals([
  "plain",
  "quote",
  "list",
  "rawBlock",
  "rawSingle",
  "nativeAttribute",
  "inlineCode",
  "fence",
  "linkLabel",
  "component",
]);

const contexts = Arbitrary.schema(
  Schema.Array(context).check(Schema.isMinLength(1), Schema.isMaxLength(12))
);

const placed = (name: string) => ({
  plain: `Use <${name}> after this.`,
  quote: `> Use <${name}> after this.`,
  list: `- Use <${name}> after this.`,
  rawBlock: `<div>\nUse <${name}> after this.\n</div>`,
  rawSingle: `<div>Use <${name}></div>`,
  nativeAttribute: `<span title="<${name}>">Example</span>`,
  inlineCode: `Example \`<${name}>\` stays.`,
  fence: `~~~md\n<${name}>\n~~~`,
  linkLabel: `[Use <${name}>](/docs)`,
  component: `<Panel>\nUse <${name}> after this.\n</Panel>`,
});

it.effect.prop(
  "SVX edits are stable and a successful conversion actually parses across generated HTML and Markdown contexts",
  [contexts],
  ([wrappers]) =>
    Effect.gen(function* validatesConversion() {
      const source = wrappers
        .map((wrapper, i) => placed(`Token${i}`)[wrapper])
        .join("\n\n");

      const converted = svxToMdfx(source, options);
      const repeated = svxToMdfx(converted.output, options);
      expect(repeated.output).toBe(converted.output);
      expect(repeated.changes).toEqual([]);

      for (const [i, wrapper] of wrappers.entries()) {
        if (
          wrapper === "rawBlock" ||
          wrapper === "rawSingle" ||
          wrapper === "nativeAttribute"
        ) {
          expect(converted.output).toContain(placed(`Token${i}`)[wrapper]);
          expect(
            converted.unconvertible.some(
              ({ code, message }) =>
                code === "Placeholder" &&
                new RegExp(`\\bToken${i}\\b`, "u").test(message)
            )
          ).toBe(true);
        }
      }

      if (converted.unconvertible.length === 0) {
        yield* parseMdfx(converted.output, options);
      }
    })
);

const fragment = Schema.Literals([
  "prose",
  "<",
  "{",
  "}",
  "\\{",
  "\\}",
  "&",
  "`",
  "``",
  "\n",
  "\n\n",
  "\r\n",
  " ",
  "\n~~~md\n<X> {code}\n~~~\n",
  "<Tag>",
  "<Panel />",
  "<Panel>",
  "</Panel>",
  "\n<div>\n<em>body</em>\n</div>\n",
  "<!-- safe -->",
  "\n> [!TIP]\n> body\n",
  "<a title='safe'>",
  "\n\n```js {1,3}\nconsole.log(1);\n```\n\n",
  "\n\nFootnote[^note&#123;x&#125;].\n\n[^note&#123;x&#125;]: Note \\{word\\}\n\n",
  "\n\n![Plain alt][img&#123;x&#125;]\n\n[img&#123;x&#125;]: /image.png\n\n",
  "\n\n[Link][ref&#123;x&#125;]\n\n[ref&#123;x&#125;]: /path\n\n",
  "\n\n<https://example.org/{token}>\n\n",
  "\n\nhttps://example.org/{token}\n\n",
  "\n\n| A | B |\n| - | - |\n| \\{word\\} | `{code}` |\n\n",
]);

const fragments = Arbitrary.schema(
  Schema.Array(fragment).check(Schema.isMinLength(1), Schema.isMaxLength(24))
);

it.prop(
  "interleaved syntax emits no braces in any string or fails with a compiler diagnostic",
  [fragments],
  ([parts]) => {
    const input = parts.join("");

    let emitted: Root;

    try {
      emitted = host.runSync(host.parse(input), input);
    } catch (error) {
      expect(error).toBeInstanceOf(MdfxDiagnostics);

      return;
    }

    expect(jsonStrings(emitted).filter((value) => /[{}]/u.test(value))).toEqual(
      []
    );
  },
  { arbitrary: { runs: 500 } }
);

const escaping = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "{": "&#123;",
  "}": "&#125;",
  a: "a",
  " ": " ",
  '"': '"',
  "'": "'",
};

it.prop(
  "terminal HAST escaping encodes exactly unsafe text characters and preserves existing raw nodes",
  [
    Arbitrary.schema(
      Schema.Array(
        Schema.Literals(["&", "<", ">", "{", "}", "a", " ", '"', "'"])
      )
    ),
  ],
  ([chars]) => {
    const text = { type: "text", value: chars.join("") };
    const raw = { type: "raw", value: '<Panel label="&#123;value&#125;" />' };
    const properties = { id: "heading", title: chars.join("") };

    const tree = {
      type: "root",
      children: [
        { type: "element", tagName: "h1", properties, children: [text, raw] },
      ],
    };

    const encoded = chars.map((char) => escaping[char]).join("");
    const escape = rehypeMdfxEscape();
    escape(tree);
    escape(tree);
    expect(tree.children).toEqual([
      {
        type: "element",
        tagName: "h1",
        properties,
        children: [
          { type: encoded === text.value ? "text" : "raw", value: encoded },
          raw,
        ],
      },
    ]);
    expect(tree.children[0]?.children[1]).toBe(raw);
  }
);

const visibleText = (node: Root | RootContent): string => {
  if (node.type === "inlineCode" || node.type === "text") {
    return node.value;
  }

  return "children" in node ? node.children.map(visibleText).join("") : "";
};

it.prop(
  "brace-free heading prose and code remain visible to text consumers",
  {
    word: Arbitrary.schema(
      Schema.Literals([
        "foo",
        "with-hyphen",
        "nested/command",
        "attr=value",
        "left & right",
        "a < b > c",
      ])
    ),
    number: Arbitrary.schema(Schema.Int),
  },
  ({ word, number }) => {
    const prose = `Using ${number} & < first > `;
    const input = `# ${prose}\`${word}\``;
    expect(visibleText(host.runSync(host.parse(input), input))).toBe(
      prose + word
    );
  }
);

it.effect.prop(
  "interleaved syntax either diagnoses or survives canonical Markdown print and reparse",
  [fragments],
  ([parts]) =>
    Effect.gen(function* roundTripsInterleavings() {
      const input = parts.join("");
      const parsed = yield* Effect.result(parseMdfx(input, options));

      if (Result.isFailure(parsed)) {
        expect(parsed.failure.diagnostics.length).toBeGreaterThan(0);

        return;
      }

      const printed = mdfxPlainText(parsed.success);
      const reparsed = yield* parseMdfx(printed, options);
      expect(mdfxPlainText(reparsed)).toBe(printed);
    }),
  { arbitrary: { runs: 500 } }
);

it.effect(
  "tracks BOM, malformed alerts and aliases at their original coordinates",
  () =>
    Effect.gen(function* checksLocations() {
      const document = yield* parseMdfx(
        "\uFEFF---\ntitle: BOM heading\n---\nBody",
        options
      );

      expect(document.frontmatter).toEqual({ title: "BOM heading" });
      const bare = yield* parseMdfx("\uFEFF<Panel />", options);
      expect(bare.root.children).toMatchObject([
        {
          type: "mdfxComponent",
          position: { start: { offset: 1, line: 1, column: 2 } },
        },
      ]);

      const invalid =
        "\uFEFF---\nbase: &origin here\ncopy: *origin\n---\n> [!note]\n\n> [!TIP]-\n\n> [!BOGUS]\n";

      const result = yield* Effect.flip(parseMdfx(invalid, options));
      expect(
        result.diagnostics.map(({ code, line, column }) => [code, line, column])
      ).toEqual([
        ["BadFrontmatter", 3, 7],
        ["BadAlert", 5, 3],
        ["BadAlert", 7, 3],
        ["BadAlert", 9, 3],
      ]);
    })
);

it.effect.prop(
  "finds and escapes near-miss alerts after a component at the original coordinates",
  [
    Arbitrary.schema(Schema.Literals(["\n", "\r\n"])),
    Arbitrary.schema(
      Schema.Literals(["[!note]", "[!INFO]-", "[!NOTE] **Same line**"])
    ),
  ],
  ([lineBreak, marker]) =>
    Effect.gen(function* mapsAlertAndConverts() {
      const source = [
        "<Panel />",
        `> ${marker}`,
        "> Body",
        "",
        "Use <Token> now.",
      ].join(lineBreak);

      const failure = yield* Effect.flip(parseMdfx(source, options));
      expect(
        failure.diagnostics.map(({ code, line, column }) => [
          code,
          line,
          column,
        ])
      ).toEqual([
        ["BadAlert", 2, 3],
        ["Placeholder", 5, 5],
      ]);
      const converted = svxToMdfx(source, options);
      expect(converted.unconvertible).toEqual([]);
      expect(converted.output).toBe(
        ["<Panel />", `> \\${marker}`, "> Body", "", "Use `<Token>` now."].join(
          lineBreak
        )
      );
      const reparsed = yield* parseMdfx(converted.output, options);
      expect(reparsed.root.children.map(({ type }) => type)).toEqual([
        "mdfxComponent",
        "blockquote",
        "paragraph",
      ]);
      expect(svxToMdfx(converted.output, options).changes).toEqual([]);
    })
);

it.effect("names the indentation fix for a tab-indented tag in prose", () =>
  Effect.gen(function* checksTabIndentation() {
    const failure = yield* Effect.flip(
      parseMdfx("Prose\n\t<Panel />", options)
    );

    expect(failure.diagnostics).toMatchObject([
      {
        code: "InlineComponent",
        line: 2,
        column: 2,
        message:
          "Inline component `Panel`. MDFX components are block-level. Fix: put it on its own line with at most three leading spaces and no tabs.",
      },
    ]);
  })
);

it.effect(
  "omits a rejected component's entire subtree from plain Markdown",
  () =>
    Effect.gen(function* filtersProjection() {
      const source =
        '<Panel label="omit">\nUnshared prose.\n<Panel>\nNested prose.\n</Panel>\n</Panel>\nShared prose.';

      const document = yield* parseMdfx(source, options);
      expect(
        mdfxPlainText(document, {
          include: (component) => component.data.attributes.label !== "omit",
        })
      ).toBe("Shared prose.\n");
    })
);

it("rebuilds the host tree from source without replacing host data and keeps invalid output unpublished", () => {
  const file = {
    value: "---\ntitle: Example\nlayout: docs\n---\nR&D < 5 \\{literal\\}",
    data: { hostMetadata: { retained: true } },
  };

  const observed: object[] = [];

  const processor = unified()
    .use(remarkParse)
    .use(() => (tree: Root) => {
      tree.children = [];
    })
    .use(remarkMdfx, { registry, emit: "svelte" })
    .use(() => (_tree, vfile) => {
      observed.push(vfile.data);
    })
    .use(remarkStringify);

  expect(String(processor.processSync(file))).toContain("&#123;literal&#125;");
  expect(observed).toEqual([
    {
      hostMetadata: { retained: true },
      mdfxFrontmatter: { title: "Example", layout: "docs" },
    },
  ]);
  expect(() => processor.processSync("[Link](/url/{literal})")).toThrow(
    MdfxDiagnostics
  );
});
