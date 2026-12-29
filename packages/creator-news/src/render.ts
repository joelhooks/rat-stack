import { Array as Arr, DateTime, Option } from "effect";

import type { NewsItem, Publication, Story } from "./snapshot.js";
import { stylesheet } from "./style.js";

interface NewsFile {
  readonly body: string;
  readonly type:
    | "text/html"
    | "text/css"
    | "text/plain"
    | "application/atom+xml";
}

export type NewsFiles = ReadonlyMap<string, NewsFile>;

const escape = (raw: string) =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const label = (row: NewsItem) =>
  ({
    blog: new URL(row.url).hostname.replace(/^www\./u, ""),
    github: "GitHub",
    npm: "npm",
    youtube: "YouTube",
  })[row.source];

const dateLabel = (timestamp: string, long: boolean) =>
  Option.match(DateTime.make(timestamp), {
    onNone: () => "",
    onSome: (time) =>
      DateTime.formatUtc(time, {
        day: "numeric",
        locale: "en-US",
        month: long ? "long" : "short",
        year: long ? "numeric" : undefined,
      }),
  });

const entryXml = ({ item, source, headline, links }: Story) => `  <entry>
    <title>${escape(headline)}${source.sample === undefined ? "" : " (sample)"}</title>
    <author><name>${escape(source.author ?? source.project ?? item.creator_slug)}</name></author>
    <id>${escape(item.url)}</id>
    <updated>${item.published_at}</updated>
${links.map((link, index) => `    <link rel="${index === 0 ? "alternate" : "related"}" href="${escape(link.url)}"/>`).join("\n")}
  </entry>`;

const atom = (
  stories: readonly Story[],
  publication: Publication
) => `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escape(publication.name)} News</title>
  <id>${escape(publication.feedId)}</id>
  <link rel="self" href="feed.xml"/>
  <updated>${escape(publication.updated)}</updated>
  <author><name>${escape(publication.name)}</name></author>
${stories.map(entryXml).join("\n")}
</feed>
`;

interface Section {
  readonly file: string;
  readonly name: string;
  readonly stories: readonly Story[];
}

const creatorFile = (slug: string) => `creator-${slug}.html`;

const sectionsFor = (stories: readonly Story[]) => {
  const formats = [
    { file: "index.html", name: "Latest", stories },
    ...(["Articles", "Videos", "Releases"] as const).flatMap((kind) => {
      const rows = stories.filter((story) => story.kind === kind);

      return rows.length
        ? [{ file: `${kind.toLowerCase()}.html`, name: kind, stories: rows }]
        : [];
    }),
  ];

  const authors = new Map<string, string>();
  const names = new Set<string>();

  for (const { item, source } of stories) {
    if (source.author !== undefined) {
      authors.set(item.creator_slug, source.author);
    }

    if (source.project !== undefined) {
      names.add(source.project);
    }
  }

  const creators = [...authors]
    .toSorted(([, a], [, b]) => a.localeCompare(b))
    .map(([slug, name]) => ({
      file: creatorFile(slug),
      name,
      stories: stories.filter((story) => story.item.creator_slug === slug),
    }));

  const projects = [...names].toSorted().map((name) => ({
    file: `project-${encodeURIComponent(name).replaceAll("_", "%5F").replaceAll("%", "_")}.html`,
    name,
    stories: stories.filter((story) => story.source.project === name),
  }));

  return { formats, creators, projects };
};

const sectionLink = (section: Section, current: Section) =>
  `<a href="${escape(section.file)}"${current.file === section.file ? ' aria-current="page"' : ""}>${escape(section.name)}</a>`;

const directory = (
  title: string,
  sections: readonly Section[],
  current: Section
) =>
  sections.length === 0
    ? ""
    : `<nav aria-label="${title}"><h2>${title}</h2>${sections.map((section) => sectionLink(section, current)).join("")}</nav>`;

const external = (url: string, text: string) =>
  `<a href="${escape(url)}" rel="noopener noreferrer">${escape(text)}</a>`;

const row = ({ item, headline, links, source }: Story, current: Section) => {
  const author =
    source.author === undefined ||
    current.file === creatorFile(item.creator_slug)
      ? ""
      : `<a href="${creatorFile(item.creator_slug)}">${escape(source.author)}</a>`;

  const providers = links
    .map((link) => external(link.url, label(link)))
    .join(" · ");

  const sample =
    source.sample === undefined
      ? ""
      : `<span class="sample">Sample ${escape(source.sample)}</span>`;

  const meta = [author, sample, providers].filter(Boolean).join(" · ");

  return `<article><h3>${external(item.url, headline)}</h3><p>${meta}</p></article>`;
};

const timeline = (section: Section, year: string) => {
  if (!section.stories.length) {
    return "<p>No updates yet.</p>";
  }

  const days = Arr.groupBy(section.stories, (story) =>
    story.item.published_at.slice(0, 10)
  );

  return Object.entries(days)
    .map(
      ([date, stories], index) =>
        `<section class="day">
      <h2><time datetime="${date}">${dateLabel(date, false)}${index !== 0 && date.startsWith(year) ? "" : ` <span>${date.slice(0, 4)}</span>`}</time></h2>
      <div>${stories.map((story) => row(story, section)).join("")}</div>
    </section>`
    )
    .join("\n");
};

const page = (
  section: Section,
  publication: Publication,
  sections: ReturnType<typeof sectionsFor>
) => {
  const brand = escape(publication.name);
  const active = escape(section.name);

  const lists =
    directory("Creators", sections.creators, section) +
    directory("Projects", sections.projects, section);

  const bySource = !sections.formats.some(({ file }) => file === section.file);

  const browseLabel = [
    sections.creators.length ? "Creators" : "",
    sections.projects.length ? "Projects" : "",
  ]
    .filter(Boolean)
    .join(" &amp; ");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>${active} · ${brand} News</title>
<link rel="stylesheet" href="news.css">
<link rel="alternate" type="application/atom+xml" href="feed.xml" title="${brand} News">
</head>
<body>
<a class="skip" href="#updates">Skip to updates</a>
<header>
  <h1><a href="index.html"><span>${brand}</span> News</a></h1>
  <a class="feed" href="feed.xml"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="3" cy="13" r="1" fill="currentColor"/><path d="M2 7a7 7 0 0 1 7 7M2 2a12 12 0 0 1 12 12"/></svg>Atom</a>
</header>
<div class="columns">
  <main id="updates">
    <nav class="formats" aria-label="Updates">${sections.formats.map((group) => sectionLink(group, section)).join("")}</nav>
    ${lists ? `<details><summary>${browseLabel}</summary><div>${lists}</div></details>` : ""}
    ${bySource ? `<div class="selection"><h2>${active}</h2><a href="index.html">All updates</a></div>` : ""}
    ${timeline(section, publication.updated.slice(0, 4))}
    <footer><time datetime="${escape(publication.updated)}">Updated ${dateLabel(publication.updated, true)}</time>${section.stories.length > 8 ? '<a class="back" href="#updates">Back to top ↑</a>' : ""}</footer>
  </main>
  ${lists ? `<aside>${lists}</aside>` : ""}
</div>
</body>
</html>`;
};

export const renderEdition = (
  stories: readonly Story[],
  publication: Publication
): NewsFiles => {
  const sections = sectionsFor(stories);

  const files = new Map<string, NewsFile>([
    [
      "feed.xml",
      { body: atom(stories, publication), type: "application/atom+xml" },
    ],
    ["news.css", { body: stylesheet, type: "text/css" }],
    [
      "robots.txt",
      { body: "User-agent: *\nDisallow: /\n", type: "text/plain" },
    ],
  ]);

  for (const section of [
    ...sections.formats,
    ...sections.creators,
    ...sections.projects,
  ]) {
    files.set(section.file, {
      body: page(section, publication, sections),
      type: "text/html",
    });
  }

  return files;
};
