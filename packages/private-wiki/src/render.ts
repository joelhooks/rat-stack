import { Match, Option } from "effect";

import { pageCitationFor } from "./corpus.js";
import {
  blockRefPath,
  citationPath,
  plainClaimText,
  wikiLinkPath,
} from "./references.js";
import type {
  CategoryGroup,
  CorpusConfig,
  CorpusSnapshot,
  Entry,
  PageView,
  RenderedClaim,
  TaxonomyNode,
} from "./schema.js";

export const privateWikiCss = `:root {
  color-scheme: light dark;
  --accent: #ff1493;
  --accent-text: #c8006e;
  --on-accent: #fff;
  --surface: #eff1f5;
  --rule: #ccd0da;
  --rule-strong: #6c6f85;
  --text-muted: #5c5f77;
  --text-quiet: #595959;
  --space-tight: 0.375rem;
  --space-small: 0.75rem;
  --space-section: 2rem;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #181825;
    --ink: #cdd6f4;
    --link: #89b4fa;
    --link-visited: #cba6f7;
    --accent-text: #ff69b4;
    --on-accent: #181825;
    --surface: #1e1e2e;
    --rule: #45475a;
    --rule-strong: #9399b2;
    --text-muted: #a6adc8;
    --text-quiet: #a6adc8;
  }
  html { background-color: var(--page); color: var(--ink); }
  a:link { color: var(--link); }
  a:visited { color: var(--link-visited); }
}
html { font: 16px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
body { box-sizing: border-box; margin: 0; padding: 1rem; }
body > header, body > main, body > footer { margin-inline: auto; max-width: 80ch; width: calc(100% - 2rem); }
.site-nav { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 2ch; justify-content: space-between; border-bottom: 1px solid var(--rule); padding-bottom: 0.75rem; margin-bottom: 1.5rem; }
.site-nav ul { display: flex; flex-wrap: wrap; gap: 0.25rem 1.5ch; list-style: none; margin: 0; padding: 0; }
.meta { color: var(--text-muted); font-size: 0.875rem; }
.claim-item { border-left: 2px solid var(--rule); margin-block: 0.75rem; padding-left: 0.75rem; }
.claim-cite { color: var(--text-muted); font-size: 0.85em; margin-left: 0.5ch; }
blockquote { border-left: 2px solid var(--rule-strong); margin-inline: 0; padding-left: 1rem; }
code { background: var(--surface); border: 1px solid var(--rule); padding: 0.1em 0.25em; }
pre { background: var(--surface); border: 1px solid var(--rule); overflow-x: auto; padding: 0.75rem 1rem; }
pre code { background: transparent; border: 0; padding: 0; }
.concept-graph { border: 1px solid var(--rule); display: block; height: auto; max-width: 100%; background: var(--surface); }
.concept-graph line.broader { stroke: var(--rule-strong); stroke-width: 1.5; }
.concept-graph line.related { stroke: var(--rule); stroke-dasharray: 4 3; stroke-width: 1.25; }
.concept-graph circle { fill: var(--accent-text); }
.concept-graph circle.top { stroke: var(--rule-strong); stroke-width: 2; }
.concept-graph text { fill: currentColor; font-size: 11px; }
.search-form { display: flex; gap: 0.5rem; margin-block: 1rem; }
.search-form input[type="search"], .gate-form input[type="password"] { flex: 1; font: inherit; padding: 0.35rem 0.5rem; }
button { cursor: pointer; font: inherit; padding: 0.35rem 0.75rem; }
`;

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const escapeAttr = (value: string): string => escapeHtml(value);

const firstNonEmpty = (...values: readonly (string | undefined)[]): string => {
  for (const value of values) {
    if (value !== undefined && value !== "") {
      return value;
    }
  }

  return "";
};

const safeHref = (raw: string): string => {
  const trimmed = raw.trim();

  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  ) {
    return trimmed;
  }

  return "#";
};

const TOKEN_PREFIX = "PWTOKENBEGIN";

const TOKEN_SUFFIX = "PWTOKENEND";

const TOKEN_RESTORE_PATTERN = /PWTOKENBEGIN(?<index>\d+)PWTOKENEND/gu;

const INLINE_CODE_PATTERN = /`(?<code>[^`]+)`/gu;

const WIKI_LINK_PATTERN = /\[\[(?<id>[^\]|]+?)(?:\|(?<label>[^\]]+?))?\]\]/gu;

const BLOCK_REF_PATTERN = /\(\((?<claimId>[\w-]+)\)\)/gu;

const TIMESTAMP_CITE_PATTERN =
  /\((?<lessonId>[\w-]+)\s*@\s*(?<ts>\d+:\d+(?::\d+)?)\)/gu;

const MARKDOWN_LINK_PATTERN = /\[(?<label>[^\]]+)\]\((?<url>[^)]+)\)/gu;

const BOLD_PATTERN = /\*\*(?<text>[^*]+)\*\*/gu;

const ITALIC_PATTERN = /\*(?<text>[^*]+)\*/gu;

const HEADING_PATTERN = /^(?<hashes>#{1,6})\s+(?<text>.+)$/u;

const renderInline = (
  text: string,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): string => {
  const tokens: string[] = [];

  const hold = (html: string): string => {
    const index = tokens.length;
    tokens.push(html);

    return `${TOKEN_PREFIX}${String(index)}${TOKEN_SUFFIX}`;
  };

  let out = text.replaceAll(INLINE_CODE_PATTERN, (_whole, code: string) =>
    hold(`<code>${escapeHtml(code)}</code>`)
  );

  out = out.replaceAll(
    WIKI_LINK_PATTERN,
    (_whole, rawId: string, rawLabel?: string) => {
      const id = rawId.trim();
      const target = corpus.aliases.get(id) ?? id;

      const label = firstNonEmpty(
        rawLabel?.trim(),
        corpus.pages.get(target)?.title,
        corpus.concepts.get(target)?.prefLabel,
        corpus.lessons.get(target)?.title,
        id
      );

      return hold(
        `<a href="${escapeAttr(wikiLinkPath(target))}">${escapeHtml(label)}</a>`
      );
    }
  );

  out = out.replaceAll(BLOCK_REF_PATTERN, (_whole, claimId: string) => {
    const claim = corpus.claims.get(claimId);

    if (claim === undefined) {
      const story = corpus.stories.get(claimId);

      if (story === undefined) {
        return hold(`<code>((${escapeHtml(claimId)}))</code>`);
      }

      const storyHref = blockRefPath(story.lessonId, story.id);
      const storyBody = firstNonEmpty(story.text, story.title, story.id);

      return hold(
        `<span class="transcluded-claim">${escapeHtml(plainClaimText(storyBody))} <a class="claim-cite" href="${escapeAttr(storyHref)}">[${escapeHtml(story.lessonId)}]</a></span>`
      );
    }

    const href = blockRefPath(claim.lessonId, claim.id);

    const citeLabel =
      claim.page > 0 && config.pageCitationPrefix !== ""
        ? `${config.pageCitationPrefix}-p${String(claim.page)}`
        : `${claim.lessonId}${claim.ts === "" ? "" : ` · ${claim.ts}`}`;

    return hold(
      `<span class="transcluded-claim">${escapeHtml(plainClaimText(claim.text))} <a class="claim-cite" href="${escapeAttr(href)}">[${escapeHtml(citeLabel)}]</a></span>`
    );
  });

  out = out.replaceAll(
    TIMESTAMP_CITE_PATTERN,
    (_whole, lessonId: string, ts: string) =>
      hold(
        `<a class="claim-cite" href="${escapeAttr(citationPath(lessonId, ts))}">(${escapeHtml(lessonId)} @ ${escapeHtml(ts)})</a>`
      )
  );

  if (config.pageCitationPrefix !== "") {
    const escapedPrefix = config.pageCitationPrefix.replaceAll(
      /[.*+?^${}()|[\]\\]/gu,
      "\\$&"
    );

    const pagePattern = new RegExp(
      `\\(${escapedPrefix}-p(?<page>\\d+)\\)`,
      "giu"
    );

    out = out.replaceAll(pagePattern, (whole, digits: string) => {
      const pageNumber = Number(digits);

      const resolved = pageCitationFor(
        corpus,
        config.pageCitationPrefix,
        pageNumber
      );

      if (Option.isNone(resolved)) {
        return escapeHtml(whole);
      }

      const href = Option.isSome(resolved.value.claimId)
        ? blockRefPath(resolved.value.lessonId, resolved.value.claimId.value)
        : wikiLinkPath(resolved.value.lessonId);

      return hold(
        `<a class="claim-cite" href="${escapeAttr(href)}">${escapeHtml(whole)}</a>`
      );
    });
  }

  out = out.replaceAll(
    MARKDOWN_LINK_PATTERN,
    (_whole, label: string, url: string) =>
      hold(`<a href="${escapeAttr(safeHref(url))}">${escapeHtml(label)}</a>`)
  );

  out = escapeHtml(out);
  out = out.replaceAll(BOLD_PATTERN, "<strong>$<text></strong>");
  out = out.replaceAll(ITALIC_PATTERN, "<em>$<text></em>");

  return out.replaceAll(TOKEN_RESTORE_PATTERN, (_whole, digits: string) => {
    const token = tokens[Number(digits)];

    return token ?? "";
  });
};

const isBlockBoundary = (trimmed: string): boolean =>
  trimmed === "" ||
  trimmed.startsWith("```") ||
  trimmed.startsWith("~~~") ||
  HEADING_PATTERN.test(trimmed) ||
  trimmed.startsWith(">") ||
  /^[-*+]\s+/u.test(trimmed);

const consumeFencedCode = (
  lines: readonly string[],
  start: number,
  fence: string
): readonly [string, number] => {
  const codeLines: string[] = [];
  let index = start + 1;

  while (index < lines.length) {
    const current = lines[index] ?? "";

    if (current.trim().startsWith(fence)) {
      index += 1;
      break;
    }

    codeLines.push(current);
    index += 1;
  }

  return [`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`, index];
};

const consumeBlockquote = (
  lines: readonly string[],
  start: number,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): readonly [string, number] => {
  const quoteLines: string[] = [];
  let index = start;

  while (index < lines.length && (lines[index] ?? "").trim().startsWith(">")) {
    quoteLines.push((lines[index] ?? "").trim().replace(/^>\s?/u, ""));
    index += 1;
  }

  return [
    `<blockquote><p>${renderInline(quoteLines.join(" "), corpus, config)}</p></blockquote>`,
    index,
  ];
};

const consumeList = (
  lines: readonly string[],
  start: number,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): readonly [string, number] => {
  const items: string[] = [];
  let index = start;

  while (
    index < lines.length &&
    /^[-*+]\s+/u.test((lines[index] ?? "").trim())
  ) {
    const text = (lines[index] ?? "").trim().replace(/^[-*+]\s+/u, "");
    items.push(`<li>${renderInline(text, corpus, config)}</li>`);
    index += 1;
  }

  return [`<ul>${items.join("")}</ul>`, index];
};

const consumeParagraph = (
  lines: readonly string[],
  start: number,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): readonly [string, number] => {
  const paragraphLines: string[] = [];
  let index = start;

  while (index < lines.length) {
    const nextTrimmed = (lines[index] ?? "").trim();

    if (isBlockBoundary(nextTrimmed)) {
      break;
    }

    paragraphLines.push(nextTrimmed);
    index += 1;
  }

  return [
    `<p>${renderInline(paragraphLines.join(" "), corpus, config)}</p>`,
    index,
  ];
};

export const renderMarkdownHtml = (
  markdown: string,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): string => {
  if (markdown.trim() === "") {
    return "";
  }

  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const trimmed = (lines[index] ?? "").trim();

    if (trimmed === "") {
      index += 1;
      continue;
    }

    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const [html, next] = consumeFencedCode(lines, index, trimmed.slice(0, 3));
      blocks.push(html);
      index = next;
      continue;
    }

    const heading = HEADING_PATTERN.exec(trimmed);

    if (heading !== null) {
      const level = Math.min(6, (heading.groups?.hashes ?? "#").length);
      const text = heading.groups?.text ?? "";

      blocks.push(
        `<h${String(level)}>${renderInline(text, corpus, config)}</h${String(level)}>`
      );
      index += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const [html, next] = consumeBlockquote(lines, index, corpus, config);
      blocks.push(html);
      index = next;
      continue;
    }

    if (/^[-*+]\s+/u.test(trimmed)) {
      const [html, next] = consumeList(lines, index, corpus, config);
      blocks.push(html);
      index = next;
      continue;
    }

    const [html, next] = consumeParagraph(lines, index, corpus, config);
    blocks.push(html);
    index = next;
  }

  return blocks.join("\n");
};

const renderEntryList = (entries: readonly Entry[]): string => {
  if (entries.length === 0) {
    return "";
  }

  const items = entries.map(
    (entry) =>
      `<li><a href="${escapeAttr(wikiLinkPath(entry.id))}">${escapeHtml(entry.title)}</a>${entry.summary === "" ? "" : ` — <span class="meta">${escapeHtml(entry.summary)}</span>`}</li>`
  );

  return `<ul>${items.join("")}</ul>`;
};

const renderGroups = (groups: readonly CategoryGroup[]): string =>
  groups
    .map(
      (group) =>
        `<section><h3>${escapeHtml(group.label)}</h3>${renderEntryList(group.entries)}</section>`
    )
    .join("\n");

const renderClaims = (
  claims: readonly RenderedClaim[],
  corpus: CorpusSnapshot,
  config: CorpusConfig
): string => {
  if (claims.length === 0) {
    return "";
  }

  const items = claims.map((claim) => {
    const videoLink =
      claim.videoUrl === null
        ? ""
        : ` · <a href="${escapeAttr(safeHref(claim.videoUrl))}" rel="noreferrer">video</a>`;

    const meta = [
      claim.kind,
      `<a href="${escapeAttr(blockRefPath(claim.lessonId, claim.id))}">${escapeHtml(claim.lessonTitle)}</a>`,
      claim.ts === "" ? "" : escapeHtml(claim.ts),
    ]
      .filter((part) => part !== "")
      .join(" · ");

    return `<article class="claim-item" id="${escapeAttr(claim.id)}"><p>${renderInline(claim.text, corpus, config)}</p><div class="meta">${meta}${videoLink}</div></article>`;
  });

  return `<section><h2>Claims</h2>${items.join("\n")}</section>`;
};

const renderTaxonomyBranch = (
  id: string,
  nodeMap: ReadonlyMap<string, TaxonomyNode>,
  visited: ReadonlySet<string>
): string => {
  if (visited.has(id)) {
    return "";
  }

  const node = nodeMap.get(id);
  const label = node?.label ?? id;
  const nextVisited = new Set([...visited, id]);

  const children = (node?.narrower ?? [])
    .map((childId) => renderTaxonomyBranch(childId, nodeMap, nextVisited))
    .filter((html) => html !== "");

  const nested = children.length === 0 ? "" : `<ul>${children.join("")}</ul>`;

  return `<li><a href="${escapeAttr(wikiLinkPath(id))}">${escapeHtml(label)}</a>${nested}</li>`;
};

const renderPageBody = (
  page: PageView,
  corpus: CorpusSnapshot,
  config: CorpusConfig
): { readonly body: string; readonly title: string } =>
  Match.value(page).pipe(
    Match.tagsExhaustive({
      Article: (article) => {
        const metaParts = [article.entry.type, article.status].filter(
          (part) => part !== ""
        );

        const sections = [
          `<h1>${escapeHtml(article.entry.title)}</h1>`,
          `<p class="meta">${escapeHtml(metaParts.join(" · "))} · <a href="${escapeAttr(`${wikiLinkPath(article.entry.id)}.md`)}">markdown</a> · <a href="${escapeAttr(`${wikiLinkPath(article.entry.id)}.json`)}">json</a></p>`,
          article.altLabels.length === 0
            ? ""
            : `<p class="meta">Also known as: ${escapeHtml(article.altLabels.join(", "))}</p>`,
          renderMarkdownHtml(article.body, corpus, config),
          article.concepts.length === 0
            ? ""
            : `<section><h2>Concepts</h2>${renderEntryList(article.concepts)}</section>`,
          article.lessons.length === 0
            ? ""
            : `<section><h2>Sources</h2>${renderEntryList(article.lessons)}</section>`,
          article.backlinks.length === 0
            ? ""
            : `<section><h2>Backlinks</h2>${renderEntryList(article.backlinks)}</section>`,
          article.unlinked.length === 0
            ? ""
            : `<section><h2>Unlinked Mentions</h2>${renderEntryList(article.unlinked)}</section>`,
        ];

        return {
          body: sections.filter((section) => section !== "").join("\n"),
          title: `${article.entry.title} — ${config.title}`,
        };
      },
      Browse: (browse) => ({
        body: `<h1>${escapeHtml(browse.label)}</h1>\n${renderGroups(browse.groups)}`,
        title: `${browse.label} — ${config.title}`,
      }),
      Concept: (concept) => {
        const sections = [
          `<h1>${escapeHtml(concept.entry.title)}</h1>`,
          `<p class="meta">concept · <a href="${escapeAttr(`${wikiLinkPath(concept.entry.id)}.md`)}">markdown</a> · <a href="${escapeAttr(`${wikiLinkPath(concept.entry.id)}.json`)}">json</a></p>`,
          concept.altLabels.length === 0
            ? ""
            : `<p class="meta">Alt labels: ${escapeHtml(concept.altLabels.join(", "))}</p>`,
          concept.entry.summary === ""
            ? ""
            : `<p>${escapeHtml(concept.entry.summary)}</p>`,
          renderMarkdownHtml(concept.body, corpus, config),
          concept.broader.length === 0
            ? ""
            : `<section><h2>Broader</h2>${renderEntryList(concept.broader)}</section>`,
          concept.narrower.length === 0
            ? ""
            : `<section><h2>Narrower</h2>${renderEntryList(concept.narrower)}</section>`,
          concept.related.length === 0
            ? ""
            : `<section><h2>Related</h2>${renderEntryList(concept.related)}</section>`,
          renderClaims(concept.claims, corpus, config),
          concept.lessons.length === 0
            ? ""
            : `<section><h2>Appearances</h2><ul>${concept.lessons
                .map(
                  (item) =>
                    `<li><a href="${escapeAttr(wikiLinkPath(item.lesson.id))}">${escapeHtml(item.lesson.title)}</a>${item.role === "" ? "" : ` (${escapeHtml(item.role)})`}${item.ts.length === 0 ? "" : ` — ${escapeHtml(item.ts.join(", "))}`}</li>`
                )
                .join("")}</ul></section>`,
          concept.backlinks.length === 0
            ? ""
            : `<section><h2>Backlinks</h2>${renderEntryList(concept.backlinks)}</section>`,
          concept.unlinked.length === 0
            ? ""
            : `<section><h2>Unlinked Mentions</h2>${renderEntryList(concept.unlinked)}</section>`,
        ];

        return {
          body: sections.filter((section) => section !== "").join("\n"),
          title: `${concept.entry.title} — ${config.title}`,
        };
      },
      Graph: (graph) => {
        const nodeMap = new Map(
          graph.nodes.map((node) => [node.id, node] as const)
        );

        const linesHtml = graph.edges
          .map((edge) => {
            const from = nodeMap.get(edge.from);
            const to = nodeMap.get(edge.to);

            if (from === undefined || to === undefined) {
              return "";
            }

            const cssClass =
              edge.relation === "Broader" ? "broader" : "related";

            return `<line class="${cssClass}" x1="${String(from.x)}" y1="${String(from.y)}" x2="${String(to.x)}" y2="${String(to.y)}" />`;
          })
          .join("");

        const nodesHtml = graph.nodes
          .map(
            (node) =>
              `<a href="${escapeAttr(wikiLinkPath(node.id))}"><circle class="${node.isTopConcept ? "top" : ""}" cx="${String(node.x)}" cy="${String(node.y)}" r="${node.isTopConcept ? "6" : "4"}" /><text x="${String(node.x + 8)}" y="${String(node.y + 4)}">${escapeHtml(node.label)}</text></a>`
          )
          .join("");

        const svg = `<svg class="concept-graph" viewBox="0 0 ${String(graph.width)} ${String(graph.height)}" role="img" aria-label="Concept graph">${linesHtml}${nodesHtml}</svg>`;

        return {
          body: `<h1>Concept Graph</h1>\n<p class="meta">${String(graph.nodes.length)} linked concepts · ${String(graph.edges.length)} edges · ${String(graph.unlinkedCount)} unlinked</p>\n${svg}`,
          title: `Concept Graph — ${config.title}`,
        };
      },
      Home: (home) => {
        const categoryHtml = home.categories
          .map(
            (category) =>
              `<section><h2><a href="/browse/${escapeAttr(encodeURIComponent(category.pageType))}">${escapeHtml(category.label)}</a></h2>${renderGroups(category.groups)}</section>`
          )
          .join("\n");

        return {
          body: `<h1>${escapeHtml(config.title)}</h1>\n<p class="meta">${escapeHtml(config.subtitle)}</p>\n${renderMarkdownHtml(home.intro, corpus, config)}\n${categoryHtml}`,
          title: config.title,
        };
      },
      Lesson: (lesson) => {
        const metaParts = [lesson.course, lesson.duration].filter(
          (part) => part !== ""
        );

        const navParts = [
          lesson.previous === null
            ? ""
            : `<a href="${escapeAttr(wikiLinkPath(lesson.previous.id))}">&larr; ${escapeHtml(lesson.previous.title)}</a>`,
          lesson.next === null
            ? ""
            : `<a href="${escapeAttr(wikiLinkPath(lesson.next.id))}">${escapeHtml(lesson.next.title)} &rarr;</a>`,
        ].filter((part) => part !== "");

        const quotesHtml =
          lesson.quotes.length === 0
            ? ""
            : `<section><h2>Quotes</h2>${lesson.quotes
                .map(
                  (quote) =>
                    `<blockquote><p>${escapeHtml(quote.text)}</p><footer class="meta">${escapeHtml(quote.ts)}</footer></blockquote>`
                )
                .join("\n")}</section>`;

        const sections = [
          `<h1>${escapeHtml(lesson.entry.title)}</h1>`,
          `<p class="meta">${escapeHtml(metaParts.join(" · "))}${lesson.videoUrl === null ? "" : ` · <a href="${escapeAttr(safeHref(lesson.videoUrl))}" rel="noreferrer">video</a>`} · <a href="${escapeAttr(`${wikiLinkPath(lesson.entry.id)}.md`)}">markdown</a> · <a href="${escapeAttr(`${wikiLinkPath(lesson.entry.id)}.json`)}">json</a></p>`,
          navParts.length === 0
            ? ""
            : `<nav class="meta">${navParts.join(" · ")}</nav>`,
          renderMarkdownHtml(lesson.before, corpus, config),
          renderClaims(lesson.claims, corpus, config),
          renderMarkdownHtml(lesson.after, corpus, config),
          quotesHtml,
          lesson.backlinks.length === 0
            ? ""
            : `<section><h2>Backlinks</h2>${renderEntryList(lesson.backlinks)}</section>`,
        ];

        return {
          body: sections.filter((section) => section !== "").join("\n"),
          title: `${lesson.entry.title} — ${config.title}`,
        };
      },
      Missing: (missing) => ({
        body: `<h1>Not Found</h1><p>No wiki page matches <code>${escapeHtml(missing.path)}</code>.</p><p><a href="/">Back to index</a></p>`,
        title: `Not Found — ${config.title}`,
      }),
      Search: (search) => {
        const form = `<form class="search-form" method="get" action="/search"><input type="search" name="q" value="${escapeAttr(search.query)}" placeholder="Search titles, altLabels, claims" aria-label="Search corpus" /><button type="submit">Search</button></form>`;

        const pagesHtml =
          search.pages.length === 0
            ? ""
            : `<section><h2>Pages (${String(search.pages.length)})</h2><ul>${search.pages
                .map(
                  (hit) =>
                    `<li><a href="${escapeAttr(wikiLinkPath(hit.entry.id))}">${escapeHtml(hit.entry.title)}</a>${hit.matchedLabel === "" ? "" : ` <span class="meta">(matched: ${escapeHtml(hit.matchedLabel)})</span>`}</li>`
                )
                .join("")}</ul></section>`;

        return {
          body: `<h1>Search</h1>\n${form}\n<div id="live-search-results">${pagesHtml}${renderClaims(search.claims, corpus, config)}</div>`,
          title:
            search.query === ""
              ? `Search — ${config.title}`
              : `Search: ${search.query} — ${config.title}`,
        };
      },
      Taxonomy: (taxonomy) => {
        const nodeMap = new Map(
          taxonomy.nodes.map((node) => [node.id, node] as const)
        );

        const branches = taxonomy.topConcepts
          .map((id) => renderTaxonomyBranch(id, nodeMap, new Set()))
          .filter((html) => html !== "");

        return {
          body: `<h1>Taxonomy</h1>\n<p class="meta">${String(taxonomy.nodes.length)} concepts · ${String(taxonomy.topConcepts.length)} top concepts</p>\n<ul>${branches.join("")}</ul>`,
          title: `Taxonomy — ${config.title}`,
        };
      },
    })
  );

export const renderPageHtml = (
  page: PageView,
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  gated: boolean
): string => {
  const { body, title } = renderPageBody(page, corpus, config);

  const logoutItem = gated
    ? `<li><form method="post" action="/_auth/logout" style="display:inline"><button type="submit">Sign out</button></form></li>`
    : "";

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>${escapeHtml(title)}</title>`,
    '<link rel="stylesheet" href="/assets/reader.css">',
    "</head>",
    "<body>",
    "<header>",
    '<nav class="site-nav" aria-label="Primary">',
    `<a href="/"><strong>${escapeHtml(config.brand)}</strong></a>`,
    "<ul>",
    '<li><a href="/taxonomy">Taxonomy</a></li>',
    '<li><a href="/graph">Graph</a></li>',
    '<li><a href="/search">Search</a></li>',
    '<li><a href="/llms.txt">llms.txt</a></li>',
    logoutItem,
    "</ul>",
    "</nav>",
    "</header>",
    `<main>${body}</main>`,
    "</body>",
    "</html>",
  ].join("\n");
};

export const renderGateChallengeHtml = (
  config: CorpusConfig,
  nextPath: string,
  invalid: boolean
): string =>
  [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>Sign in — ${escapeHtml(config.title)}</title>`,
    '<link rel="stylesheet" href="/assets/reader.css">',
    "</head>",
    "<body>",
    "<main>",
    `<h1>${escapeHtml(config.brand)}</h1>`,
    "<p>This private corpus requires an access key.</p>",
    invalid ? '<p role="alert">Invalid access key. Try again.</p>' : "",
    '<form class="gate-form" method="post" action="/_auth/login">',
    `<input type="hidden" name="next" value="${escapeAttr(nextPath)}">`,
    '<label for="passphrase">Access key</label> ',
    '<input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required> ',
    '<button type="submit">Unlock</button>',
    "</form>",
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");
