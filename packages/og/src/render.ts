import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

import { svgProblems } from "./brief.ts";
import { pageKind } from "./page.ts";
import type { OgPage } from "./page.ts";

export { approvedOgArtworks, ogArtworkByRoute } from "./artworks/index.ts";

export type { ApprovedOgArtwork } from "./artworks/index.ts";

export { ogImagePath } from "./coverage.ts";

export {
  VisualBrief,
  artworkProblems,
  briefDigest,
  cardDigest,
  svgProblems,
} from "./brief.ts";

export { pageBrief } from "./page.ts";

export type { OgPage } from "./page.ts";

export const ogAssets = {
  bold: new URL("../assets/fonts/JetBrainsMono-Bold.ttf", import.meta.url),
  regular: new URL(
    "../assets/fonts/JetBrainsMono-Regular.ttf",
    import.meta.url
  ),
  display: new URL("../assets/fonts/InterTight-ExtraBold.ttf", import.meta.url),
  rat: new URL("../assets/rat.svg", import.meta.url),
  cartridges: new URL("../assets/cartridges.png", import.meta.url),
};

export const renderMarks = (svg: string) => {
  if (svgProblems(svg, true).length > 0) {
    throw new Error("Invalid rat emblem");
  }

  const mark = (color: string) =>
    renderRatPng(svg.replace("#181825", color), 378).toString("base64");

  return { light: mark("#181825"), dark: mark("#f4f1ea") };
};

const edition = (route: string) =>
  route
    .split("")
    .reduce(
      (value, char) => (value * 31 + (char.codePointAt(0) ?? 0)) % 10_000,
      0
    );

export const surfaceFor = (route: string) => {
  if (route === "/" || route === "/lore/cartridges") {
    return "light";
  }

  return route === "/lore/the-fence" || edition(route) % 2 === 1
    ? "dark"
    : "light";
};

const block = <Children>(
  style: Record<string, string | number>,
  children: Children,
  key: string | null = null
) => ({
  key,
  props: { children, style: { display: "flex", ...style } },
  type: "div",
});

const image = (data: string, size: number) => ({
  key: null,
  props: {
    src: `data:image/png;base64,${data}`,
    style: { height: size, objectFit: "contain", width: size },
  },
  type: "img",
});

export const renderOgSvg = (
  page: OgPage,
  displayFont: Buffer,
  regularFont: Buffer,
  boldFont: Buffer,
  marks: ReturnType<typeof renderMarks>
) => {
  const { title, routePath: route, artwork } = page;
  const surface = surfaceFor(route);
  const dark = surface === "dark";
  const paper = dark ? "#181825" : "#f4f1ea";
  const ink = dark ? "#f4f1ea" : "#181825";
  const accent = dark ? "#ff69b4" : "#ff1493";
  const rule = `1px solid ${ink}`;
  const kind = pageKind(route).toUpperCase();
  const number = String(edition(route)).padStart(4, "0");
  const short = artwork === undefined && title.length <= 13;
  const columnWidth = artwork === undefined ? 766 : 642;
  const width = short ? 1104 : columnWidth;

  const row = {
    alignItems: "center",
    justifyContent: "space-between",
    height: 62,
    width: 1104,
  };

  const plate =
    artwork === undefined
      ? block(
          { position: "absolute", right: 30, bottom: short ? 30 : 61 },
          image(marks[surface], short ? 320 : 350)
        )
      : block(
          {
            position: "absolute",
            right: 48,
            top: 129,
            height: 364,
            width: 426,
            border: rule,
            alignItems: "center",
            justifyContent: "center",
          },
          image(artwork, 402)
        );

  const words = title.trim().split(/\s+/u).length;
  const artworkLines = artwork !== undefined && words <= 2 ? words : undefined;
  const lineLimit = short ? 1 : artworkLines;

  const draw = (size: number): Promise<string> => {
    let height = 0;

    const headline = block(
      {
        fontFamily: "Inter Tight",
        fontWeight: 800,
        fontSize: size,
        letterSpacing: -size * 0.032,
        lineHeight: 1.01,
        wordBreak: "break-word",
        width,
      },
      title,
      "headline"
    );

    const tree = block(
      {
        backgroundColor: paper,
        color: ink,
        fontFamily: "JetBrains Mono",
        fontSize: 21,
        flexDirection: "column",
        height: 630,
        padding: "18px 48px",
        width: 1200,
      },
      [
        block({ ...row, borderBottom: rule, fontWeight: 700 }, [
          block({ letterSpacing: 1 }, `RATSTACK.SH · ${kind}`),
          block({ height: 22, width: 74, backgroundColor: accent }, ""),
        ]),
        block(
          { height: 470, justifyContent: "center", flexDirection: "column" },
          [
            headline,
            ...(short
              ? [
                  block(
                    {
                      fontSize: 29,
                      lineHeight: 1.25,
                      width: 735,
                      height: 132,
                      marginTop: 20,
                    },
                    page.description.length <= 112 && page.description !== title
                      ? page.description
                      : ""
                  ),
                ]
              : []),
          ]
        ),
        plate,
        block({ ...row, borderTop: rule }, [
          block(
            { fontSize: Math.min(21, Math.floor(1370 / route.length)) },
            route
          ),
          block({ fontWeight: 700 }, `[ ${number} // RAT STACK ]`),
        ]),
      ]
    );

    return satori(tree, {
      width: 1200,
      height: 630,
      embedFont: true,
      fonts: [
        { name: "Inter Tight", data: displayFont, weight: 800 },
        { name: "JetBrains Mono", data: regularFont, weight: 400 },
        { name: "JetBrains Mono", data: boldFont, weight: 700 },
      ],
      onNodeDetected: (node) => {
        if (node.key === "headline") {
          ({ height } = node);
        }
      },
    }).then((svg) =>
      height >
        (lineLimit === undefined
          ? 427
          : Math.min(427, size * lineLimit * 1.2)) && size > 12
        ? draw(Math.floor(size * 0.9))
        : svg
    );
  };

  const longestWord = Math.max(
    ...title.split(/\s+/u).map((word) => word.length)
  );

  return draw(
    Math.min(
      artwork === undefined ? 192 : Math.floor(width / (longestWord * 0.55)),
      short ? 192 : 174,
      Math.floor(Math.sqrt((width * 790) / title.length))
    )
  );
};

export const renderOgPng = (svg: string) =>
  new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();

export const renderRatPng = (
  ratSvg: string,
  size: number,
  background?: string
) => {
  const options = {
    fitTo: { mode: "width", value: size },
    font: { loadSystemFonts: false },
  } as const;

  return new Resvg(
    ratSvg,
    background === undefined ? options : { ...options, background }
  )
    .render()
    .asPng();
};
