export interface BacklinkReference {
  readonly route: string;
  readonly title: string;
  readonly description: string;
  readonly context: string;
}

export interface BacklinkPage {
  readonly route: string;
  readonly title: string;
  readonly description: string;
  readonly bodyHtml: string;
}

export const backlinkRoute = (href: string, origin: string) => {
  const sameOrigin = href.startsWith(`${origin}/`);

  const route =
    (sameOrigin ? href.slice(origin.length) : href).split(/[?#]/u)[0] ?? "";

  return route.replace(/\.md$/u, "");
};

const plainText = (html: string) =>
  html
    .replaceAll(/<a\b[^>]*class="paragraph-link"[^>]*>[\s\S]*?<\/a>/gu, "")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/gu, " ")
    .trim();

const createSegmenter = () =>
  new Intl.Segmenter("en", { granularity: "sentence" });

const clipContext = (sentence: string) =>
  sentence.length > 480 ? `${sentence.slice(0, 477).trimEnd()}…` : sentence;

export const sentenceContext = (text: string, offset: number) =>
  clipContext(
    createSegmenter().segment(text).containing(offset)?.segment.trim() ?? ""
  );

export const backlinkContext = (
  html: string,
  target: string,
  origin: string
) => {
  for (const match of html.matchAll(
    /<(?:p|li)\b[^>]*>(?<body>[\s\S]*?)<\/(?:p|li)>/gu
  )) {
    const body = match.groups?.body ?? "";

    const link = [
      ...body.matchAll(/<a\b[^>]*href="(?<href>[^"]+)"[^>]*>/gu),
    ].find(
      (anchor) => backlinkRoute(anchor.groups?.href ?? "", origin) === target
    );

    if (link === undefined) {
      continue;
    }

    const before = plainText(body.slice(0, link.index));
    const after = plainText(body.slice(link.index));
    const sentenceStart = before.search(/[^.!?]*$/u);

    const sentence =
      `${before.slice(sentenceStart)} ${after.split(/(?<=[.!?])\s/u)[0] ?? ""}`.trim();

    return clipContext(sentence);
  }

  return "";
};

export const buildBacklinkIndex = (
  pages: readonly BacklinkPage[],
  links: readonly { readonly from: string; readonly to: string }[],
  origin: string
): ReadonlyMap<string, readonly BacklinkReference[]> => {
  const byRoute = new Map(pages.map((page) => [page.route, page]));
  const index = new Map<string, BacklinkReference[]>();

  for (const { from, to } of links) {
    const page = byRoute.get(from);
    const entries = index.get(to) ?? [];

    if (
      from === to ||
      page === undefined ||
      entries.some((entry) => entry.route === from)
    ) {
      continue;
    }

    entries.push({
      context: backlinkContext(page.bodyHtml, to, origin),
      description: page.description,
      route: from,
      title: page.title,
    });
    index.set(to, entries);
  }

  for (const entries of index.values()) {
    entries.sort((left, right) => left.title.localeCompare(right.title));
  }

  return index;
};

export const backlinksFor = (
  index: ReadonlyMap<string, readonly BacklinkReference[]>,
  route: string
) => index.get(route) ?? [];
