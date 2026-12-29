import { Array as Arr, DateTime, Option } from "effect";

import type { Edition, EditionEntry, Selection } from "./edition.js";
import type { ShareCard } from "./share.js";
import type { NewsItem, Publication, Story } from "./snapshot.js";
import { stylesheet } from "./style.js";

interface TextFile {
  readonly body: string;
  readonly type:
    | "text/html"
    | "text/css"
    | "text/plain"
    | "application/atom+xml";
}

type NewsFile =
  | TextFile
  | { readonly type: "image/png"; readonly body: Uint8Array<ArrayBuffer> };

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

const entryXml = (
  { item, source, headline, links }: Story,
  publication: Publication,
  entry?: EditionEntry
) => {
  const url = entry?.url ?? item.url;

  const author =
    entry === undefined
      ? (source.author ?? source.project ?? item.creator_slug)
      : (publication.editor ?? publication.name);

  return `  <entry>
    <title>${escape(entry?.headline ?? headline)}${source.sample === undefined ? "" : " (sample)"}</title>
    <author><name>${escape(author)}</name></author>
    <id>${escape(url)}</id>
    <published>${item.published_at}</published>
    <updated>${entry === undefined ? item.published_at : escape(publication.updated)}</updated>
    ${entry === undefined ? "" : `<summary type="text">${escape(entry.take)}</summary>`}
${links.map((link) => `    <link rel="${link.url === url ? "alternate" : "related"}" href="${escape(link.url)}"/>`).join("\n")}
  </entry>`;
};

const atom = (
  entries: readonly string[],
  publication: Publication,
  all = false
) => `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escape(publication.name)} News${all ? " · All items" : ""}</title>
  <id>${escape(publication.feedId)}${all ? "#all" : ""}</id>
  <link rel="self" href="${all ? "all.xml" : "feed.xml"}"/>
  <updated>${escape(publication.updated)}</updated>
  <author><name>${escape(publication.name)}</name></author>
${entries.join("\n")}
</feed>
`;

interface Section {
  readonly file: string;
  readonly name: string;
  readonly stories: readonly Story[];
}

const creatorFile = (slug: string) => `creator-${slug}.html`;

const sectionsFor = (stories: readonly Story[], edition?: Edition) => {
  const selected = edition
    ? [edition.lead, ...edition.picks, ...edition.shipping]
    : [];

  const all = {
    file: edition ? "all.html" : "index.html",
    name: edition ? "All items" : "Latest",
    stories,
  };

  const formats: Section[] = [
    ...(edition
      ? [
          {
            file: "index.html",
            name: "Front page",
            stories: selected.map((selection) => selection.story),
          },
        ]
      : []),
    all,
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

  return { formats, creators, projects, all, selected, edition };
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

const attribution = (
  { item, links, source, headline }: Story,
  current: Section,
  includeVersion = false
) => {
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

  return [includeVersion ? escape(headline) : "", author, sample, providers]
    .filter(Boolean)
    .join(" · ");
};

const row = (story: Story, current: Section) =>
  `<article><h3>${external(story.item.url, story.headline)}</h3><p>${attribution(story, current)}</p></article>`;

const takeHtml = (text: string) => {
  const parts = text.split("`");

  if (parts.length % 2 === 0) {
    return escape(text);
  }

  return parts
    .map((part, index) =>
      index % 2 === 0 ? escape(part) : `<code>${escape(part)}</code>`
    )
    .join("");
};

const selectionRow = ({ entry, story }: Selection, current: Section) => {
  const heading = entry.section === "lead" ? "h2" : "h3";

  const showVersion =
    story.kind === "Releases" && entry.headline !== story.headline;

  const date = dateLabel(story.item.published_at, false);

  return `<article class="${entry.section}"><${heading}>${external(entry.url, entry.headline)}</${heading}><p class="take">${takeHtml(entry.take)}</p><p>${attribution(story, current, showVersion)} · <time datetime="${story.item.published_at}">${date}</time></p></article>`;
};

const frontPage = (
  edition: Edition,
  current: Section,
  publication: Publication
) =>
  `<div class="issue">${publication.editor === undefined ? "" : `Edited by ${escape(publication.editor)} · `}<time datetime="${escape(publication.updated)}">${dateLabel(publication.updated, true)}</time></div>
  ${selectionRow(edition.lead, current)}
  <section class="picks"><h2>Picks</h2>${edition.picks.map((pick) => selectionRow(pick, current)).join("")}</section>
  <section class="notes"><h2>Shipping notes</h2>${edition.shipping.map((note) => selectionRow(note, current)).join("")}</section>`;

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

const socialTags = (
  section: Section,
  publication: Publication,
  card: ShareCard,
  lead?: EditionEntry
) => {
  const site = `${publication.name} News`;
  const title = `${lead?.headline ?? section.name} · ${site}`;

  const description =
    lead?.take.replaceAll("`", "") ??
    section.stories[0]?.headline ??
    "Creator updates and project releases";

  const pageUrl =
    section.file === "index.html" ? card.baseUrl : card.baseUrl + section.file;

  const image = card.baseUrl + card.filename;

  const tags = [
    ["og:type", "website"],
    ["og:site_name", site],
    ["og:title", title],
    ["og:description", description],
    ["og:url", pageUrl],
    ["og:image", image],
    ["og:image:type", "image/png"],
    ["og:image:width", "1200"],
    ["og:image:height", "630"],
    ["og:image:alt", card.alt],
    ["twitter:card", "summary_large_image"],
    ["twitter:title", title],
    ["twitter:description", description],
    ["twitter:image", image],
    ["twitter:image:alt", card.alt],
  ] as const;

  return tags
    .map(
      ([key, value]) =>
        `<meta ${key.startsWith("og:") ? "property" : "name"}="${key}" content="${escape(value)}">\n`
    )
    .join("");
};

const page = (
  section: Section,
  publication: Publication,
  sections: ReturnType<typeof sectionsFor>,
  card?: ShareCard
) => {
  const brand = escape(publication.name);
  const active = escape(section.name);

  const lists =
    directory("Creators", sections.creators, section) +
    directory("Projects", sections.projects, section);

  const bySource = !sections.formats.some(({ file }) => file === section.file);
  const front = section.file === "index.html" ? sections.edition : undefined;
  const full = sections.edition !== undefined && front === undefined;
  const feed = full ? "all.xml" : "feed.xml";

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
${card === undefined ? "" : socialTags(section, publication, card, front?.lead.entry)}<title>${active} · ${brand} News</title>
<link rel="stylesheet" href="news.css">
<link rel="alternate" type="application/atom+xml" href="${feed}" title="${brand} News${full ? " · All items" : ""}">
</head>
<body>
<a class="skip" href="#updates">Skip to updates</a>
<header>
  <h1><a href="index.html"><span>${brand}</span> News</a></h1>
  <a class="feed" href="${feed}" aria-label="${full ? "All items" : "News"} Atom feed"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="3" cy="13" r="1" fill="currentColor"/><path d="M2 7a7 7 0 0 1 7 7M2 2a12 12 0 0 1 12 12"/></svg>Atom</a>
</header>
<div class="columns">
  <main id="updates">
    <nav class="formats" aria-label="Updates">${sections.formats.map((group) => sectionLink(group, section)).join("")}</nav>
    ${lists ? `<details><summary>${browseLabel}</summary><div>${lists}</div></details>` : ""}
    ${bySource ? `<div class="selection"><h2>${active}</h2><a href="${sections.all.file}">All items</a></div>` : ""}
    ${front ? frontPage(front, section, publication) : timeline(section, publication.updated.slice(0, 4))}
    <footer>${front ? '<a class="back" href="all.html">All items</a>' : `<time datetime="${escape(publication.updated)}">Updated ${dateLabel(publication.updated, true)}</time>`}${section.stories.length > 8 ? '<a class="back" href="#updates">Back to top ↑</a>' : ""}</footer>
  </main>
  ${lists ? `<aside>${lists}</aside>` : ""}
</div>
</body>
</html>`;
};

export const renderEdition = (
  stories: readonly Story[],
  publication: Publication,
  edition?: Edition,
  card?: ShareCard
): NewsFiles => {
  const sections = sectionsFor(stories, edition);
  const complete = stories.map((story) => entryXml(story, publication));

  const primary = edition
    ? sections.selected.map(({ story, entry }) =>
        entryXml(story, publication, entry)
      )
    : complete;

  const files = new Map<string, NewsFile>([
    [
      "feed.xml",
      { body: atom(primary, publication), type: "application/atom+xml" },
    ],
    ["news.css", { body: stylesheet, type: "text/css" }],
    [
      "robots.txt",
      { body: "User-agent: *\nDisallow: /\n", type: "text/plain" },
    ],
  ]);

  if (card) {
    files.set(card.filename, { type: "image/png", body: card.png });
  }

  if (edition) {
    files.set("all.xml", {
      body: atom(complete, publication, true),
      type: "application/atom+xml",
    });
  }

  for (const section of [
    ...sections.formats,
    ...sections.creators,
    ...sections.projects,
  ]) {
    files.set(section.file, {
      body: page(section, publication, sections, card),
      type: "text/html",
    });
  }

  return files;
};
