import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { sentenceContext } from "../src/wiki-backlinks.ts";
import {
  compileWiki,
  ContentBuildError,
  contentLinks,
  contentRoot,
  htmlPlainText,
  htmlTokens,
  InvalidWikiCompilerLimit,
  parseContentMarkdown,
  stringifyContentMarkdown,
  visitContentNodes,
  wikiCompilerLimits,
  wikiMdfxMessage,
  withMarkdownParseCache,
} from "../src/wiki-compiler.ts";
import type { WikiSourcePage } from "../src/wiki-compiler.ts";

const number = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 18 }))
);

const suffix = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))
);

const boolean = Arbitrary.schema(Schema.Boolean);

const digraph = Arbitrary.schema(
  Schema.Array(Schema.Array(Schema.Boolean).check(Schema.isMaxLength(8))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8)
  )
);

const origin = "https://wiki.example.test";

const page = (routePath: string, text: string): WikiSourcePage => ({
  group: "wiki",
  id: routePath,
  routePath,
  sourcePath: `content${routePath}.svx`,
  text,
  title: routePath,
  url: `${origin}${routePath}`,
});

const compile = (pages: readonly WikiSourcePage[]) =>
  compileWiki({ origin, pages });

const indexedRoute = (id: number, index: number) => `/p-${id}-${index}`;

it.effect.prop(
  "rendering one page cannot change another copy of the same Markdown",
  { suffix },
  ({ suffix: id }) =>
    Effect.sync(() => {
      const href = indexedRoute(id, 1);
      const source = `---\ntitle: First\n---\n\n[Page](${href})`;

      for (const file of ["first.md", "second.md", "third.md"]) {
        const root = parseContentMarkdown(source, file);
        expect(contentLinks(root)).toEqual([{ context: "", href, line: 5 }]);

        visitContentNodes(root, (node) => {
          if (node.type === "link") {
            node.url = "/rewritten";
          }
        });
      }
    }).pipe(withMarkdownParseCache)
);

it.prop(
  "HTML backlink offsets match the legacy prefix parse",
  { number, boolean },
  ({ number: depth, boolean: short }) => {
    const tags = Array.from(
      { length: depth },
      (_, index) => ["div", "ul", "li", "p", "pre", "ol"][index % 6]
    );

    const open = tags.map((name) => `<${name}>`).join("");

    const close = tags
      .toReversed()
      .map((name) => `</${name}>`)
      .join("");

    const html = `${open}First &amp; last. <a href="/a">${short ? "N" : ""}</a>${short ? "ext" : "Next"} sentence. <a href="/b"></a>Last one.${close}`;
    const plain = htmlPlainText(html);

    const expected = htmlTokens(html).flatMap(({ start, attributes }) =>
      attributes.href === undefined
        ? []
        : [
            {
              href: attributes.href,
              line: 1,
              context: sentenceContext(
                plain,
                htmlPlainText(html.slice(0, start)).length
              ),
            },
          ]
    );

    expect(expected).toHaveLength(2);
    const sourcePath = "content/backlinks.svx";

    expect(
      contentLinks(
        parseContentMarkdown(html, sourcePath),
        false,
        true,
        sourcePath
      )
    ).toEqual(expected);
  }
);

it("HTML backlink lines follow the raw source after entity decoding", () => {
  const sourcePath = "content/lines.svx";

  const source =
    '---\ntitle: Lines\n---\n\n<div>First &amp; last.\n<a href="/a">Next &amp; final.</a>\n</div>';

  const root = parseContentMarkdown(source, sourcePath);

  expect(contentLinks(root, false, true, sourcePath)).toEqual([
    { href: "/a", context: "Next & final.", line: 6 },
  ]);
});

it.effect.prop(
  "invalid overrides cannot silently relax a limit",
  { number },
  ({ number: amount }) =>
    Effect.gen(function* refuseInvalidOverride() {
      for (const pages of [-amount, amount + 0.5, Number.NaN]) {
        const result = yield* compileWiki({
          origin,
          pages: [],
          limits: { pages },
        });

        const [issue] = result.diagnostics;

        expect(result.ok).toBe(false);
        expect(Schema.is(InvalidWikiCompilerLimit)(issue?.cause)).toBe(true);
        expect(issue?.cause).toMatchObject({
          limit: "pages",
          value: String(pages),
        });
      }
    })
);

it.effect.prop(
  "every internal link resolves or reports its source file and line",
  { number, suffix, headerLines: number, frontmatter: boolean },
  ({ number: count, suffix: id, headerLines, frontmatter }) =>
    Effect.gen(function* linkLocations() {
      const header = frontmatter
        ? `---\n${"# metadata\n".repeat(headerLines)}title: Sample\n---\n\n`
        : "";

      const pages = Array.from({ length: count }, (_, index) =>
        page(
          indexedRoute(id, index),
          `${header}First paragraph.\n\nSee [next](${indexedRoute(id, (index + 1) % count)}).`
        )
      );

      expect((yield* compile(pages)).ok).toBe(true);
      expect(yield* compile(pages.slice(0, -1))).toMatchObject({
        ok: false,
        diagnostics: [
          {
            file: `content${indexedRoute(id, count - 2)}.svx`,
            line: 3 + (frontmatter ? headerLines + 4 : 0),
            what: `Internal link ${indexedRoute(id, count - 1)} resolves to unserved route ${indexedRoute(id, count - 1)}.`,
          },
        ],
      });
    })
);

const cyclicByClosure = (edges: readonly (readonly number[])[]) => {
  const reachable = edges.map((row) => new Set(row));

  for (const [via, departures] of reachable.entries()) {
    for (const arrivals of reachable) {
      if (arrivals.has(via)) {
        for (const destination of departures) {
          arrivals.add(destination);
        }
      }
    }
  }

  return reachable.some((targets, index) => targets.has(index));
};

const graphRoute = (index: number) => `/p-${index}`;

const graphPages = (
  edges: readonly (readonly number[])[],
  labels: readonly number[] = []
) => {
  const route = (index: number) => graphRoute(labels[index] ?? index);

  return edges.map((targets, index) =>
    page(
      route(index),
      targets.map((target) => `<Ref target="${route(target)}" />`).join("\n\n")
    )
  );
};

it.effect.prop(
  "Ref cycle diagnostics agree with transitive closure on random digraphs",
  { digraph },
  ({ digraph: matrix }) =>
    Effect.gen(function* refCycleOracle() {
      const edges = matrix.map((row) =>
        row
          .slice(0, matrix.length)
          .flatMap((edge, index) => (edge ? [index] : []))
      );

      const result = yield* compile(graphPages(edges));

      const cyclic = cyclicByClosure(edges);

      expect(!result.ok).toBe(cyclic);

      if (!result.ok) {
        expect(
          result.diagnostics.every(({ what }) => what.startsWith("Ref cycle"))
        ).toBe(true);
      }
    })
);

const ranks = Arbitrary.schema(
  Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
  ).check(Schema.isMinLength(8), Schema.isMaxLength(8))
);

it.effect.prop(
  "Ref DAGs with diamonds compile regardless of route order",
  { digraph, ranks, order: ranks },
  ({ digraph: matrix, ranks: priorities, order }) =>
    Effect.gen(function* refDags() {
      const size = Math.max(5, matrix.length);

      const diamond: readonly (readonly number[])[] = [
        [1, 2],
        [3],
        [3],
        [4],
        [],
      ];

      const labels = Array.from({ length: size }, (_, index) => index).toSorted(
        (a, b) => (priorities[a] ?? 0) - (priorities[b] ?? 0)
      );

      const edges = Array.from({ length: size }, (_, index) => {
        const generated = (matrix[index] ?? [])
          .slice(0, size)
          .flatMap((edge, target) => (edge && index < target ? [target] : []));

        return [...new Set([...(diamond[index] ?? []), ...generated])];
      });

      const pages = graphPages(edges, labels)
        .map((source, index) => ({ source, priority: order[index] ?? 0 }))
        .toSorted((a, b) => a.priority - b.priority)
        .map(({ source }) => source);

      expect(yield* compile(pages)).toMatchObject({ ok: true });
    })
);

const quoteRingPages = (
  count: number,
  id: number,
  header: boolean,
  quoteFirst: boolean,
  nested: boolean
) =>
  Array.from({ length: count }, (_, index) => {
    const route = `/p-${index}`;
    const destination = `/p-${(index + 1) % count}#claim-${id}`;
    const ref = `<Ref target="${destination}" />`;
    const claim = `- Claim ${index}. {#claim-${id}}`;
    const prefix = header ? `## Section ${index}\n\n` : "";

    const separate = quoteFirst ? `${ref}\n\n${claim}` : `${claim}\n\n${ref}`;

    const body = nested ? `${claim}\n\n  ${ref}` : separate;

    return page(route, `${prefix}${body}`);
  });

it.effect.prop(
  "rings of block quotes only cycle when each quoted list item contains the next Ref",
  { number, suffix, header: boolean, quoteFirst: boolean },
  ({ number: count, suffix: id, header, quoteFirst }) =>
    Effect.gen(function* blockQuoteRings() {
      const independent = yield* compile(
        quoteRingPages(count, id, header, quoteFirst, false)
      );

      expect(independent.ok).toBe(true);

      if (independent.ok) {
        expect(independent.transclusions).toHaveLength(count);
        expect(
          independent.transclusions.every(
            ({ childStarts }) => childStarts.length === 0
          )
        ).toBe(true);
      }

      const cyclic = yield* compile(
        quoteRingPages(count, id, header, quoteFirst, true)
      );

      expect(cyclic.ok).toBe(false);

      if (!cyclic.ok) {
        expect(cyclic.diagnostics).toHaveLength(1);
        expect(cyclic.diagnostics[0]?.what).toMatch(/^Ref cycle/u);
      }
    })
);

it.effect.prop(
  "redirects keep caller fragments unless the redirect names a replacement",
  { suffix, replacement: boolean },
  ({ suffix: id, replacement }) =>
    Effect.gen(function* redirectFragments() {
      const caller = `anchor-${id}`;
      const target = replacement ? `new-${id}` : caller;
      const destination = replacement ? `/new#${target}` : "/new";

      const pages = [
        page("/new", `The claim. {#${target}}`),
        page("/link", `Read [the claim](/old#${caller}).`),
        page("/ref", `<Ref target="/old#${caller}" />`),
      ];

      const sourcePath = "redirects.svx";
      const redirect = { destination, sourcePath, line: id };
      const redirects = new Map([["/old", redirect]]);
      const result = yield* compileWiki({ origin, pages, redirects });

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(
          result.transclusions.map(({ to, target: anchor }) => [to, anchor])
        ).toEqual([["/new", target]]);
        expect(result.backlinks.get("/new")?.has("/link")).toBe(true);
        expect(result.backlinks.has("/old")).toBe(false);
      }

      const missing = new Map([
        ["/old", { ...redirect, destination: "/missing" }],
      ]);

      expect(
        yield* compileWiki({ origin, pages, redirects: missing })
      ).toMatchObject({
        ok: false,
        diagnostics: [
          { file: sourcePath, line: id },
          { file: "content/link.svx" },
          { file: "content/ref.svx" },
        ],
      });
    })
);

it.effect.prop(
  "a batch cannot remove an anchor until every affected caller is updated",
  { number, suffix },
  ({ number: count, suffix: id }) =>
    Effect.gen(function* anchorRemoval() {
      const anchor = `anchor-${id}`;

      const callers = Array.from({ length: count }, (_, index) =>
        page(
          `/caller-${index}`,
          index % 2 === 0
            ? `Read [the claim](/source#${anchor}).`
            : `<Ref target="/source#${anchor}" />`
        )
      );

      expect(
        (yield* compile([
          page("/source", `The claim. {#${anchor}}`),
          ...callers,
        ])).ok
      ).toBe(true);

      const removed = yield* compile([
        page("/source", "The claim."),
        ...callers,
      ]);

      expect(removed).toMatchObject({ ok: false });

      if (!removed.ok) {
        expect(removed.diagnostics.map(({ file }) => file)).toEqual(
          callers.map(({ sourcePath }) => sourcePath)
        );
      }

      expect(
        (yield* compile([
          page("/source", "The claim. {#replacement}"),
          ...callers.map((caller) => ({
            ...caller,
            text: caller.text.replace(anchor, "replacement"),
          })),
        ])).ok
      ).toBe(true);
    })
);

it.effect.prop(
  "a backlink quotes the source sentence, across Markdown formatting",
  { number, suffix },
  ({ number: count, suffix: id }) =>
    Effect.gen(function* backlinkSentences() {
      const sources = Array.from({ length: count }, (_, index) =>
        page(
          `/from-${index}`,
          `Prelude. Read **the [claim ${id}](/target)** in passage ${index}. Closing thought.`
        )
      );

      const compiled = yield* compile([
        page("/target", "Target page."),
        ...sources,
      ]);

      expect(compiled).toMatchObject({ ok: true });

      if (compiled.ok) {
        expect([...(compiled.backlinks.get("/target") ?? [])]).toEqual(
          sources.map(({ routePath }, index) => [
            routePath,
            `Read the claim ${id} in passage ${index}.`,
          ])
        );
      }
    })
);

it.effect.prop(
  "glossary warnings use the configured heading and do not block",
  { suffix },
  ({ suffix: id }) =>
    Effect.gen(function* glossaryWarnings() {
      const glossaryPath = `/dictionary-${id}`;

      const glossary = page(
        glossaryPath,
        "## Matrix Clock\n\nThe clock measures logical time."
      );

      const linked = yield* compileWiki({
        origin,
        glossaryPath,
        pages: [
          glossary,
          page("/clock", `Use a [Matrix Clock](${glossaryPath}#matrix-clock).`),
        ],
      });

      expect(linked).toMatchObject({ ok: true, diagnostics: [] });

      const unlinked = yield* compileWiki({
        origin,
        glossaryPath,
        pages: [
          glossary,
          page("/clock", "---\ntitle: Clock\n---\n\nUse a Matrix Clock."),
        ],
      });

      expect(unlinked).toMatchObject({
        ok: true,
        diagnostics: [
          { severity: "warning", file: "content/clock.svx", line: 5 },
        ],
      });
    })
);

it.effect("default glossary route warns on first use", () =>
  Effect.gen(function* defaultGlossary() {
    const result = yield* compile([
      page("/glossary", "## Event Sourcing"),
      page("/post", "Try Event Sourcing today."),
    ]);

    expect(result).toMatchObject({
      ok: true,
      diagnostics: [{ severity: "warning", file: "content/post.svx", line: 1 }],
    });
    expect(result.diagnostics[0]?.fix).toContain("/glossary#event-sourcing");
  })
);

it.effect.prop(
  "warning caps cannot hide a later missing image",
  { number, suffix },
  ({ number: count, suffix: id }) =>
    Effect.gen(function* cappedWarnings() {
      const asset = `/image-${id}.svg`;
      const text = `${"## Heading\n\n".repeat(count + 2)}![An image](${asset})`;
      const pages = [page("/headings", text)];
      const limits = { diagnostics: count };

      const accepted = yield* compileWiki({
        origin,
        pages,
        limits,
        knownRoutes: new Set([asset]),
      });

      const rejected = yield* compileWiki({ origin, pages, limits });

      const one = yield* compileWiki({
        origin,
        pages,
        limits: { diagnostics: 1 },
      });

      expect(one.ok).toBe(false);
      expect(one.diagnostics).toEqual(
        rejected.diagnostics.filter(({ severity }) => severity === "error")
      );
      expect(accepted.ok).toBe(true);
      expect(accepted.diagnostics).toHaveLength(count);
      expect(
        accepted.diagnostics.every(({ severity }) => severity === "warning")
      ).toBe(true);
      expect(rejected.ok).toBe(false);
      expect(rejected.diagnostics).toHaveLength(count);
      expect(
        rejected.diagnostics.filter(({ severity }) => severity === "error")
      ).toEqual([
        {
          file: "content/headings.svx",
          line: (count + 2) * 2 + 1,
          severity: "error",
          what: `Internal link ${asset} resolves to unserved route ${asset}.`,
          why: "Readers would follow the link to a 404.",
          fix: `change the link to a published route, or publish a page at \`${asset}\`.`,
        },
      ]);
    })
);

it.effect.prop(
  "transclusion edge counts are checked before expanding repeated selections",
  { number },
  ({ number: count }) =>
    Effect.gen(function* edgeBudget() {
      const pages = [
        page("/fanout", '<Ref target="/branch" />\n\n'.repeat(count)),
        page("/branch", '<Ref target="/leaf" />\n\n'.repeat(count)),
        page("/leaf", "The leaf."),
      ];

      expect(
        yield* compileWiki({
          origin,
          pages,
          limits: { dependencyEdges: count * count },
        })
      ).toMatchObject({ ok: true });

      const rejected = yield* compileWiki({
        origin,
        pages,
        limits: { dependencyEdges: count * count - 1 },
      });

      expect(rejected).toMatchObject({
        ok: false,
        diagnostics: [
          {
            file: "content/fanout.svx",
            what: `Wiki candidate exceeds the Ref dependency edge count limit: ${count * count} > ${count * count - 1}.`,
          },
        ],
      });
    })
);

it.effect.prop(
  "a doubling Ref chain is bounded by expanded size",
  { number },
  ({ number: count }) =>
    Effect.gen(function* transitiveQuoteBudget() {
      const depth = 6 + (count % 8);

      const pages = Array.from({ length: depth }, (_, index) =>
        page(
          `/chain-${index}`,
          `<Ref target="/chain-${index + 1}" />\n\n`.repeat(2)
        )
      );

      pages.push(page(`/chain-${depth}`, "The leaf."));

      const safe = yield* compile(pages);

      const rejected = yield* compileWiki({
        origin,
        pages,
        limits: { quotedUnits: depth * 160 },
      });

      expect(safe.ok).toBe(true);
      expect(rejected.ok).toBe(false);
      expect(rejected.diagnostics[0]?.what).toContain(
        "expanded quote units limit"
      );
    })
);

it.effect.prop(
  "the depth budget reports the offending page and undefined keeps the default",
  { number },
  ({ number: count }) =>
    Effect.gen(function* nestingBudget() {
      const depth = wikiCompilerLimits.depth + count;
      const nested = page("/nested", `${"> ".repeat(depth)}A claim.`);

      const result = yield* compileWiki({
        origin,
        pages: [page("/first", "Plain source."), nested],
        limits: { depth: undefined },
      });

      expect(Object.isFrozen(wikiCompilerLimits)).toBe(true);
      expect(result).toMatchObject({
        ok: false,
        diagnostics: [
          {
            file: nested.sourcePath,
            line: 1,
            what: `Wiki candidate exceeds the AST depth limit: ${wikiCompilerLimits.depth + 1} > ${wikiCompilerLimits.depth}.`,
          },
        ],
      });
    })
);

it.effect.prop(
  "source limits identify the page that crosses the bound",
  { number },
  ({ number: units }) =>
    Effect.gen(function* sourceBudget() {
      const pages = [
        page("/fits", "a".repeat(units)),
        page("/overflow", "b".repeat(units)),
      ];

      const count = yield* compileWiki({ origin, pages, limits: { pages: 1 } });

      const length = yield* compileWiki({
        origin,
        pages,
        limits: { sourceUnits: units },
      });

      expect(count).toMatchObject({
        ok: false,
        diagnostics: [
          {
            file: "content/overflow.svx",
            what: "Wiki candidate exceeds the page count limit: 2 > 1.",
          },
        ],
      });
      expect(length).toMatchObject({
        ok: false,
        diagnostics: [
          {
            file: "content/overflow.svx",
            what: `Wiki candidate exceeds the cumulative source units limit: ${units * 2} > ${units}.`,
          },
        ],
      });
    })
);

it.effect("explicit block anchors cannot collide with HTML IDs", () =>
  Effect.gen(function* htmlAnchorCollision() {
    const result = yield* compile([
      page(
        "/claim",
        '<div id="claim">An HTML anchor.</div>\n\nA block anchor. {#claim}'
      ),
    ]);

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([
      {
        file: "content/claim.svx",
        line: 3,
        severity: "error",
        what: "Duplicate wiki anchor claim.",
        why: "The explicit anchor collides with an existing element ID.",
        fix: "rename the explicit anchor in content/claim.svx.",
      },
    ]);
  })
);

it.effect.prop(
  "duplicate explicit IDs produce one error and no phantom suffix",
  { suffix },
  ({ suffix: salt }) =>
    Effect.gen(function* explicitAnchorCollision() {
      const id = `claim-${salt}`;
      const duplicate = page("/claim", `First {#${id}}\n\nSecond {#${id}}`);

      const caller = page(
        "/caller",
        `[Do not invent a second answer](/claim#${id}-2).`
      );

      const result = yield* compile([duplicate, caller]);

      expect(result).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "DuplicateAnchor",
            file: duplicate.sourcePath,
            line: 3,
            what: `Duplicate wiki anchor ${id}.`,
          },
          {
            what: `Internal link /claim#${id}-2 names a missing anchor on /claim.`,
          },
        ],
      });
    })
);

it.effect.prop(
  "HTML links and duplicate IDs keep their token lines",
  { number },
  ({ number: count }) =>
    Effect.gen(function* htmlTokenLines() {
      const body = Array.from(
        { length: count },
        (_, index) => `<a href="/missing-${index}" id="same">Missing.</a>`
      ).join("\n");

      const source = page("/html", `<div>\n${body}\n</div>`);
      const result = yield* compile([source]);

      const ids = result.diagnostics.filter(({ what }) =>
        what.startsWith("Duplicate wiki anchor")
      );

      const links = result.diagnostics.filter(({ what }) =>
        what.startsWith("Internal link")
      );

      expect(result.ok).toBe(false);
      expect(ids.map(({ line }) => line)).toEqual(
        Array.from({ length: count - 1 }, (_, index) => index + 3)
      );
      expect(links.map(({ line }) => line)).toEqual(
        Array.from({ length: count }, (_, index) => index + 2)
      );
    })
);

it.effect.prop(
  "bad frontmatter retains its typed source failure",
  { suffix },
  ({ suffix: id }) =>
    Effect.gen(function* typedParseFailure() {
      const source = page(`/bad-${id}`, "---\ntitle: Unclosed\n");
      const rejected = yield* compile([source]);

      expect(rejected).toMatchObject({
        ok: false,
        diagnostics: [{ file: source.sourcePath, line: 1, severity: "error" }],
      });
      const [issue] = rejected.diagnostics;
      expect(Schema.is(ContentBuildError)(issue?.cause)).toBe(true);
      expect(issue).toMatchObject({ code: "BadFrontmatter" });
    })
);

it.effect("reports authored diagnostics by code, source file and line", () =>
  Effect.gen(function* authoredDiagnostics() {
    const examples = [
      ["<Unregistered />", "UnknownTag", "Unknown component `Unregistered`."],
      ['<Ref target="relative" />', "BadProps", "Invalid props for `Ref`"],
      ["Run {expression}.", "SvelteExpression", "expression"],
      ["Invalid {#1bad}", "BadAnchor", "anchor"],
      ["Wrong {#x} position", "BadAnchor", "anchor"],
      [
        "Text <Sources /> remains inline.",
        "InlineComponent",
        "Inline component `Sources`.",
      ],
    ];

    for (const [body, code, what] of examples) {
      const source = page("/malformed", `# Title\n\n${body}`);
      const result = yield* compile([source]);

      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]).toMatchObject({
        code,
        file: source.sourcePath,
        line: 3,
      });
      expect(result.diagnostics[0]?.what.toLowerCase()).toContain(
        what?.toLowerCase()
      );
      expect(result.diagnostics[0]?.fix).not.toContain("Fix:");
    }
  })
);

it.effect("preserves code markers and resolves Ref page and id", () =>
  Effect.gen(function* anchorSeams() {
    const compiled = yield* compile([
      page("/a", "A quoted claim. {#claim}\n\nShow `{#literal}`."),
      page("/b", '<Ref page="/a" id="claim" />'),
    ]);

    expect(compiled.ok).toBe(true);

    if (compiled.ok) {
      expect(
        compiled.transclusions.map(({ nodes }) =>
          stringifyContentMarkdown(contentRoot(nodes))
        )
      ).toEqual(["A quoted claim.\n"]);
    }

    const literal = yield* compile([
      page("/a", "Show `{#literal}`."),
      page("/b", '<Ref page="/a" id="literal" />'),
    ]);

    expect(literal.ok).toBe(false);
    expect(literal.diagnostics[0]?.what).toContain("literal");
  })
);

it("supplies a repair when an MDFX message has no Fix delimiter", () => {
  expect(
    wikiMdfxMessage("Unexpected token. More details.", "claims.svx")
  ).toEqual({
    what: "Unexpected token.",
    fix: "repair the source in `claims.svx` at this line.",
  });
});

it.effect("rejects inline Ref markup in ordinary Markdown pages", () =>
  Effect.gen(function* inlineLegacyRef() {
    const result = yield* compile([
      page("/a", "A claim. {#claim}"),
      {
        ...page("/b", 'Text <Ref page="/a" id="claim" /> here.'),
        sourcePath: "content/b.md",
      },
    ]);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          file: "content/b.md",
          line: 1,
          what: "Ref must be a standalone block.",
        },
      ],
    });
  })
);

it.effect(
  "resolves a heading ID and rejects an authored heading collision",
  () =>
    Effect.gen(function* authoredHeading() {
      const heading = page(
        "/a",
        "# Title {#Authored_Title}\n\nFirst paragraph."
      );

      const link = page("/b", "[Read the title](/a#Authored_Title).");
      const success = yield* compile([heading, link]);

      expect(success).toMatchObject({ ok: true });

      if (success.ok) {
        expect(success.headingIds.get("/a")).toEqual(["Authored_Title"]);
      }

      const collision = yield* compile([
        {
          ...heading,
          text: `${heading.text}\n\nA second block. {#Authored_Title}`,
        },
      ]);

      expect(collision).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "DuplicateAnchor",
            what: "Duplicate wiki anchor Authored_Title.",
          },
        ],
      });
    })
);

it.effect(
  "allows a self-reference to an independent block and does not copy its explicit ID",
  () =>
    Effect.gen(function* selfQuote() {
      const compiled = yield* compile([
        page(
          "/page",
          'A standalone claim. {#claim}\n\n<Ref target="#claim" />'
        ),
      ]);

      expect(compiled).toMatchObject({ ok: true });

      if (compiled.ok) {
        expect(
          compiled.transclusions.map(({ nodes }) =>
            stringifyContentMarkdown(contentRoot(nodes))
          )
        ).toEqual(["A standalone claim.\n"]);
      }
    })
);
