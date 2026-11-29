import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  compileWiki,
  contentRoot,
  stringifyContentMarkdown,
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

it.prop(
  "every internal link resolves or reports its source file and line",
  { number, suffix, headerLines: number, frontmatter: boolean },
  ({ number: count, suffix: id, headerLines, frontmatter }) => {
    const route = (index: number) => `/p-${id}-${index}`;

    const header = frontmatter
      ? `---\n${"# metadata\n".repeat(headerLines)}title: Sample\n---\n\n`
      : "";

    const pages = Array.from({ length: count }, (_, index) =>
      page(
        route(index),
        `${header}First paragraph.\n\nSee [next](${route((index + 1) % count)}).`
      )
    );

    expect(compile(pages).ok).toBe(true);
    expect(compile(pages.slice(0, -1))).toMatchObject({
      ok: false,
      diagnostics: [
        {
          file: `content${route(count - 2)}.svx`,
          line: 3 + (frontmatter ? headerLines + 4 : 0),
          what: `Internal link ${route(count - 1)} resolves to unserved route ${route(count - 1)}.`,
        },
      ],
    });
  }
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

it.prop(
  "Ref cycle diagnostics agree with transitive closure on random digraphs",
  { digraph },
  ({ digraph: matrix }) => {
    const edges = matrix.map((row) =>
      row
        .slice(0, matrix.length)
        .flatMap((edge, index) => (edge ? [index] : []))
    );

    const result = compile(graphPages(edges));

    const cyclic = cyclicByClosure(edges);

    expect(!result.ok).toBe(cyclic);

    if (!result.ok) {
      expect(
        result.diagnostics.every(({ what }) => what.startsWith("Ref cycle"))
      ).toBe(true);
    }
  }
);

const ranks = Arbitrary.schema(
  Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
  ).check(Schema.isMinLength(8), Schema.isMaxLength(8))
);

it.prop(
  "Ref DAGs with diamonds compile regardless of route order",
  { digraph, ranks },
  ({ digraph: matrix, ranks: priorities }) => {
    const size = Math.max(5, matrix.length);
    const diamond: readonly (readonly number[])[] = [[1, 2], [3], [3], [4], []];

    const labels = Array.from({ length: size }, (_, index) => index).toSorted(
      (a, b) => (priorities[a] ?? 0) - (priorities[b] ?? 0)
    );

    const edges = Array.from({ length: size }, (_, index) => {
      const generated = (matrix[index] ?? [])
        .slice(0, size)
        .flatMap((edge, target) => (edge && index < target ? [target] : []));

      return [...new Set([...(diamond[index] ?? []), ...generated])];
    });

    expect(compile(graphPages(edges, labels))).toMatchObject({ ok: true });
  }
);

it.prop(
  "mutual quotes only cycle when the quoted blocks contain the Refs",
  { suffix },
  ({ suffix: id }) => {
    const a = `/a-${id}`;
    const b = `/b-${id}`;
    const aRef = `<Ref target="${a}#claim" />`;
    const bRef = `<Ref target="${b}#claim" />`;

    const independent = compile([
      page(a, `- Claim A. {#claim}\n\n${bRef}`),
      page(b, `- Claim B. {#claim}\n\n${aRef}`),
    ]);

    expect(independent).toMatchObject({
      ok: true,
      transclusions: [
        { from: a, to: b, target: "claim", childStarts: [] },
        { from: b, to: a, target: "claim", childStarts: [] },
      ],
    });

    const cyclic = compile([
      page(a, `- Claim A. {#claim}\n\n  ${bRef}`),
      page(b, `- Claim B. {#claim}\n\n  ${aRef}`),
    ]);

    expect(cyclic.ok).toBe(false);

    if (!cyclic.ok) {
      expect(cyclic.diagnostics).toHaveLength(1);
      expect(cyclic.diagnostics[0]?.what).toMatch(/^Ref cycle/u);
    }
  }
);

it.prop(
  "redirects keep caller fragments unless the redirect names a replacement",
  { suffix, replacement: boolean },
  ({ suffix: id, replacement }) => {
    const caller = `anchor-${id}`;
    const target = replacement ? `new-${id}` : caller;
    const destination = replacement ? `/new#${target}` : "/new";

    const pages = [
      page("/new", `The claim. {#${target}}`),
      page("/link", `Read [the claim](/old#${caller}).`),
      page("/ref", `<Ref target="/old#${caller}" />`),
    ];

    const redirects = new Map([["/old", destination]]);
    const result = compileWiki({ origin, pages, redirects });

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(
        result.transclusions.map(({ to, target: anchor }) => [to, anchor])
      ).toEqual([["/new", target]]);
      expect(result.backlinks.get("/new")?.has("/link")).toBe(true);
      expect(result.backlinks.has("/old")).toBe(false);
    }

    expect(
      compileWiki({ origin, pages, redirects: new Map([["/old", "/missing"]]) })
        .ok
    ).toBe(false);
  }
);

it.prop(
  "a batch cannot remove an anchor until every affected caller is updated",
  { number, suffix },
  ({ number: count, suffix: id }) => {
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
      compile([page("/source", `The claim. {#${anchor}}`), ...callers]).ok
    ).toBe(true);

    const removed = compile([page("/source", "The claim."), ...callers]);
    expect(removed).toMatchObject({ ok: false });

    if (!removed.ok) {
      expect(removed.diagnostics.map(({ file }) => file)).toEqual(
        callers.map(({ sourcePath }) => sourcePath)
      );
    }

    expect(
      compile([
        page("/source", "The claim. {#replacement}"),
        ...callers.map((caller) => ({
          ...caller,
          text: caller.text.replace(anchor, "replacement"),
        })),
      ]).ok
    ).toBe(true);
  }
);

it.prop(
  "a backlink quotes the source sentence, across Markdown formatting",
  { number, suffix },
  ({ number: count, suffix: id }) => {
    const sources = Array.from({ length: count }, (_, index) =>
      page(
        `/from-${index}`,
        `Prelude. Read **the [claim ${id}](/target)** in passage ${index}. Closing thought.`
      )
    );

    const compiled = compile([page("/target", "Target page."), ...sources]);

    expect(compiled).toMatchObject({ ok: true });

    if (compiled.ok) {
      expect([...(compiled.backlinks.get("/target") ?? [])]).toEqual(
        sources.map(({ routePath }, index) => [
          routePath,
          `Read the claim ${id} in passage ${index}.`,
        ])
      );
    }
  }
);

it("uses glossary heading IDs and rejects unlinked first use on its source line", () => {
  const glossary = page(
    "/glossary",
    "## Matrix Clock\n\nThe clock measures logical time."
  );

  expect(
    compile([
      glossary,
      page("/clock", "Use a [Matrix Clock](/glossary#matrix-clock)."),
    ]).ok
  ).toBe(true);
  expect(
    compile([
      glossary,
      page("/clock", "---\ntitle: Clock\n---\n\nUse a Matrix Clock."),
    ])
  ).toMatchObject({
    ok: false,
    diagnostics: [
      {
        file: "content/clock.svx",
        line: 5,
      },
    ],
  });
});

it("allows a self-reference to an independent block and does not copy its explicit ID", () => {
  const compiled = compile([
    page("/page", 'A standalone claim. {#claim}\n\n<Ref target="#claim" />'),
  ]);

  expect(compiled).toMatchObject({ ok: true });

  if (compiled.ok) {
    expect(
      compiled.transclusions.map(({ nodes }) =>
        stringifyContentMarkdown(contentRoot(nodes))
      )
    ).toEqual(["A standalone claim.\n"]);
  }
});
