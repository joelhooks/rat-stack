import { cardDigest, ogAssets, renderOgPng } from "@rat-stack/og";
import { hasOgPngDimensions } from "@rat-stack/og/coverage";
import { Effect, FileSystem, Path } from "effect";
import satori from "satori";

import type { CardBrief, NewsCard } from "../src/share.js";

const block = <Children>(
  style: Record<string, string | number>,
  children: Children,
  key: string | null = null
) => ({
  key,
  props: { children, style: { display: "flex", ...style } },
  type: "div",
});

const draw = (
  brief: CardBrief,
  host: string,
  display: Buffer,
  regular: Buffer
) => {
  const width = 1072;
  const ink = "#141416";
  const rule = `3px solid ${ink}`;

  const row = {
    width,
    height: 88,
    alignItems: "center",
    justifyContent: "space-between",
  };

  const render = (size: number): Promise<ReturnType<typeof rasterize>> => {
    let height = 0;

    const title = block(
      {
        fontFamily: "Inter Tight",
        fontWeight: 800,
        fontSize: size,
        letterSpacing: -size * 0.018,
        lineHeight: 1.02,
        wordBreak: "break-word",
        textWrap: "balance",
        width,
      },
      brief.headline,
      "headline"
    );

    const release =
      brief.release === undefined
        ? []
        : [
            block(
              {
                width,
                fontFamily: "Inter Tight",
                fontSize: 36,
                fontWeight: 800,
                lineHeight: 1.1,
                marginBottom: 12,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              },
              brief.release,
              "release"
            ),
          ];

    const tree = block(
      {
        height: 630,
        width: 1200,
        padding: "24px 64px",
        backgroundColor: "#ffffff",
        color: ink,
        flexDirection: "column",
        fontFamily: "JetBrains Mono",
        fontSize: 26,
      },
      [
        block({ ...row, borderBottom: rule }, [
          block(
            {
              fontFamily: "Inter Tight",
              fontSize: 45,
              fontWeight: 800,
              letterSpacing: -0.8,
            },
            brief.publication
          ),
          block({}, brief.date),
        ]),
        block(
          { height: 406, flexDirection: "column", justifyContent: "center" },
          [...release, title]
        ),
        block({ ...row, borderTop: rule }, [
          block(
            {},
            brief.editor === undefined ? "" : `Edited by ${brief.editor}`
          ),
          block({}, host),
        ]),
      ]
    );

    return satori(tree, {
      width: 1200,
      height: 630,
      embedFont: true,
      fonts: [
        { name: "Inter Tight", data: display, weight: 800 },
        { name: "JetBrains Mono", data: regular, weight: 400 },
      ],
      onNodeDetected: (node) => {
        if (node.key === "headline") {
          ({ height } = node);
        }
      },
    }).then((svg) =>
      height > (brief.release === undefined ? 352 : 300) && size > 24
        ? render(Math.floor(size * 0.91))
        : rasterize(svg)
    );
  };

  return render(154);
};

const rasterize = (svg: string) => {
  const png = new Uint8Array(renderOgPng(svg));

  if (!hasOgPngDimensions(png)) {
    throw new Error("Invalid edition image dimensions");
  }

  return { png, digest: cardDigest(png) };
};

export const newsCard = Effect.fn("CreatorNews.newsCard")(function* newsCard(
  baseUrl: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const display = Buffer.from(
    yield* fs.readFile(yield* path.fromFileUrl(ogAssets.display))
  );

  const regular = Buffer.from(
    yield* fs.readFile(yield* path.fromFileUrl(ogAssets.regular))
  );

  return {
    baseUrl,
    render: (brief: CardBrief) =>
      draw(brief, new URL(baseUrl).hostname, display, regular),
  } satisfies NewsCard;
});
