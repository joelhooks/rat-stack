import type { Brief } from "./brief.ts";

export interface OgPage {
  readonly description: string;
  readonly routePath: `/${string}`;
  readonly title: string;
  readonly artwork?: string;
  readonly artworkCaption?: string;
}

export const pageKind = (route: string) =>
  route === "/" ? "home" : (route.split("/")[1] ?? "page");

export const pageBrief = ({
  routePath: route,
  title,
  description,
  artwork,
  artworkCaption,
}: OgPage): Brief => {
  const kind = pageKind(route);

  const caption =
    artworkCaption ??
    (artwork === undefined
      ? "A ballpoint drawing of a rat."
      : "Three removable cartridges labeled database, auth and flags.");

  return {
    route,
    kind,
    title,
    thesis: title,
    caption,
    summary: description,
    alt: `${title}. ${description === title ? "" : `${description} `}${caption}`,
    facts: [{ claim: description, source: route }],
  };
};
