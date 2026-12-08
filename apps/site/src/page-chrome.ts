const agentPointerLine =
  /^> For agents: start with the \[agent guide\]\([^)\n]*\)\.[^\n]*\n?/mu;

const newsPointerLine = /^New on \/news: [^\n]*\(\/news\)\.\n?/mu;

const frontmatterBlock = /^---\n[\s\S]*?\n---\n/u;

export const backlinkFooterHeadings = [
  "## Linked from",
  "## Unlinked mentions",
] as const;

const footerStart = (text: string) => {
  let first = text.length;

  for (const heading of backlinkFooterHeadings) {
    const index = text.indexOf(`\n${heading}\n`);

    if (index !== -1 && index < first) {
      first = index;
    }
  }

  return first;
};

const sectionEntries = (footer: string, heading: string) => {
  const start = footer.indexOf(`${heading}\n`);

  if (start === -1) {
    return 0;
  }

  const rest = footer.slice(start + heading.length + 1);
  const next = rest.search(/^## /mu);

  return (next === -1 ? rest : rest.slice(0, next))
    .split("\n")
    .filter((line) => line.startsWith("- ")).length;
};

export interface PageFooters {
  readonly body: string;
  readonly linkedFrom: number;
  readonly mentions: number;
}

export const splitBacklinkFooters = (text: string): PageFooters => {
  const start = footerStart(text);
  const footer = text.slice(start);

  return {
    body: start === text.length ? text : `${text.slice(0, start).trimEnd()}\n`,
    linkedFrom: sectionEntries(footer, "## Linked from"),
    mentions: sectionEntries(footer, "## Unlinked mentions"),
  };
};

export const withoutPagePointers = (text: string) =>
  text.replace(agentPointerLine, "").replace(newsPointerLine, "");

export const collapseBlankLines = (text: string) =>
  text.replaceAll(/\n{3,}/gu, "\n\n");

export const indexedBodyText = (text: string) =>
  collapseBlankLines(
    splitBacklinkFooters(
      withoutPagePointers(text.replace(frontmatterBlock, ""))
    ).body
  );

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export interface BacklinkTarget {
  readonly kind: string;
  readonly routePath: string;
  readonly slug?: string;
}

export const backlinkLine = (
  target: BacklinkTarget,
  linkedFrom: number,
  mentions: number
) => {
  if (linkedFrom === 0 && mentions === 0) {
    return "";
  }

  const counts = `${plural(linkedFrom, "page links", "pages link")} here, with ${plural(mentions, "unlinked mention", "unlinked mentions")}`;

  return target.kind === "lore" && target.slug !== undefined
    ? `Backlinks: ${counts}. Call backlinks({ "slug": "${target.slug}" }) or mentions({ "slug": "${target.slug}" }) for the lists.`
    : `Backlinks: ${counts}. The Markdown page at ${target.routePath} lists them.`;
};

export const readText = (
  resource: BacklinkTarget & { readonly text: string }
) => {
  const { body, linkedFrom, mentions } = splitBacklinkFooters(
    withoutPagePointers(resource.text)
  );

  const line = backlinkLine(resource, linkedFrom, mentions);

  return collapseBlankLines(line === "" ? body : `${body}\n${line}\n`);
};
