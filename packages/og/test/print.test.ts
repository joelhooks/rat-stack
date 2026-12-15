import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";

import { hasOgPngDimensions } from "../src/coverage.ts";
import {
  VisualBrief,
  artworkProblems,
  briefDigest,
  cardDigest,
  pageBrief,
  renderMarks,
  renderOgSvg,
  renderOgPng,
  surfaceFor,
  svgProblems,
} from "../src/render.ts";
import type { OgPage } from "../src/render.ts";

const page = {
  routePath: "/lore/fence",
  title: "The Fence",
  description: "Types, lint, tests and hooks guard each commit.",
} as const;

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "prints repeatable 1200×630 cards on both surfaces and composites the plate",
    () =>
      Effect.gen(function* print() {
        const fs = yield* FileSystem.FileSystem;

        const display = Buffer.from(
          yield* fs.readFile(
            fileURLToPath(
              new URL(
                "../assets/fonts/InterTight-ExtraBold.ttf",
                import.meta.url
              )
            )
          )
        );

        const regular = Buffer.from(
          yield* fs.readFile(
            fileURLToPath(
              new URL(
                "../assets/fonts/JetBrainsMono-Regular.ttf",
                import.meta.url
              )
            )
          )
        );

        const bold = Buffer.from(
          yield* fs.readFile(
            fileURLToPath(
              new URL("../assets/fonts/JetBrainsMono-Bold.ttf", import.meta.url)
            )
          )
        );

        const rat = Buffer.from(
          yield* fs.readFile(
            fileURLToPath(new URL("../assets/rat.svg", import.meta.url))
          )
        );

        const plate = Buffer.from(
          yield* fs.readFile(
            fileURLToPath(new URL("../assets/cartridges.png", import.meta.url))
          )
        );

        const marks = renderMarks(rat.toString());
        const artwork = plate.toString("base64");

        const render = (input: OgPage) =>
          Effect.promise(() =>
            renderOgSvg(input, display, regular, bold, marks)
          ).pipe(Effect.map(renderOgPng));

        const medium = {
          ...page,
          routePath: "/lore/cartridges",
          title: "A cartridge owns one job and its resources",
        } as const;

        expect(surfaceFor(page.routePath)).toBe("dark");
        expect(surfaceFor(medium.routePath)).toBe("light");
        const digests = new Set<string>();

        for (const input of [
          page,
          medium,
          { ...medium, artwork },
          {
            ...page,
            title:
              "Workers answer requests, Durable Objects own named state and a queue carries the work across deployments",
          },
        ]) {
          const first = yield* render(input);
          expect(hasOgPngDimensions(first)).toBe(true);
          expect(first.equals(yield* render(input))).toBe(true);
          digests.add(cardDigest(first));
        }

        expect(digests.size).toBe(4);
      })
  );
});

it("refuses incomplete briefs, filename alts, stale claims and changed source bytes", () => {
  const brief = pageBrief(page);

  for (const alt of [
    " ",
    "/lore/fence",
    "card.png",
    "https://example.org/card",
  ]) {
    expect(Schema.is(VisualBrief)({ ...brief, alt })).toBe(false);
  }

  expect(
    Schema.is(VisualBrief)(
      pageBrief({
        routePath: "/lore/search",
        title: "/search",
        description: "Search the published pages.",
      })
    )
  ).toBe(true);

  expect(
    Schema.is(VisualBrief)({ ...brief, facts: [{ claim: "missing source" }] })
  ).toBe(false);
  const bytes = Buffer.from("approved");

  const approved = Schema.decodeSync(VisualBrief)({
    ...brief,
    artwork: {
      assetId: "plate",
      light: "paper.png",
      dark: "ink.png",
      sha256: cardDigest(bytes),
      briefDigest: briefDigest(brief),
    },
  });

  expect(artworkProblems(approved, bytes)).toEqual([]);
  expect(
    artworkProblems({ ...approved, facts: [] }, Buffer.from("changed"))
  ).toHaveLength(2);
});

const diagram = (body: string) =>
  `<svg><title>Flow</title><desc>Data moves to the reader.</desc>${body}</svg>`;

it("requires accessible diagram labels and rejects executable or remote content", () => {
  expect(
    svgProblems(
      diagram(
        `<use href= "#reader"/><rect fill="url('#reader')" stroke='url( "#reader" )' clip-path="url(#reader)"/>`
      ),
      true
    )
  ).toEqual([]);
  expect(svgProblems("<svg/>", true)).toHaveLength(2);

  for (const body of [
    '<image href="http://host/image"/>',
    '<use xlink:href="https://host/icon"/>',
    '<style>@import "url"</style>',
    "<script/>",
    '<g onload="run()"/>',
    '<rect fill="url(https://example.com)"/>',
    "<rect fill=\"url('https://example.com')\"/>",
  ]) {
    expect(svgProblems(diagram(body), true)).not.toEqual([]);
  }
});
