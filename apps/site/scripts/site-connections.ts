import { pageConnections } from "@rat-stack/core/site-graph";
import type {
  SiteIndexValue,
  PageConnectionsValue,
} from "@rat-stack/core/site-graph";

import type { BacklinkReference } from "./backlink-lib.ts";
import { escapeHtmlAttribute, escapeHtmlText } from "./document-html.ts";

const groups = [
  ["connections", "Connections", "connections"],
  ["referencedBy", "Referenced by", "linked-from"],
  ["peopleAndProjects", "People & projects", "people-and-projects"],
  ["glossaryTerms", "Glossary terms", "glossary-terms"],
] as const;

const limit = 20;

type Row = PageConnectionsValue["connections"][number];

const markdownText = (value: string) =>
  value.replaceAll(/[\\`*_[\]<>]/gu, "\\$&").replaceAll(/\s+/gu, " ");

const htmlLink = (label: string, href: string) =>
  `<a href="${escapeHtmlAttribute(href)}">${escapeHtmlText(label)}</a>`;

const markdownLink = (label: string, href: string) =>
  `[${markdownText(label)}](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`;

const line = (
  { node, edge, direction }: Row,
  context: string | undefined,
  link: typeof htmlLink,
  text: typeof markdownText
) => {
  const [source] = edge.evidence;

  const target =
    node.kind === "topic" ? source.url : (node.routePath ?? node.url);

  const credit = direction === "in" ? `${edge.kind} → this page` : edge.kind;
  const excerpt = source.excerpt ?? context;

  return [
    link(node.kind === "topic" ? node.id : node.label, target),
    credit,
    ...new Set(
      edge.evidence.map((item) => {
        const basis =
          item.url === node.url ||
          item.url === target ||
          item.basis === "Explicit link"
            ? text(item.basis)
            : link(item.basis, item.url);

        return item.checked === undefined
          ? basis
          : `${basis}, checked ${item.checked}`;
      })
    ),
    ...(excerpt === undefined || excerpt === "" ? [] : [text(excerpt)]),
  ].join(" · ");
};

export const siteConnections = (
  index: SiteIndexValue,
  route: string,
  backlinks: readonly BacklinkReference[] = []
) => {
  const rows = pageConnections(index, route);
  const html: string[] = [];
  const markdown: string[] = [];

  for (const [key, title, id] of groups) {
    const entries = rows[key];

    if (entries.length === 0) {
      continue;
    }

    const visible = entries
      .toSorted(
        (a, b) =>
          Number(b.node.kind === "page") - Number(a.node.kind === "page")
      )
      .slice(0, limit);

    const context = (row: Row) =>
      row.direction === "in"
        ? backlinks.find((item) => item.route === row.node.routePath)?.context
        : undefined;

    const more = entries.length > limit;
    const label = `All ${entries.length} in the site graph`;
    html.push(
      `<section class="bibliography" aria-labelledby="${id}"><h2 id="${id}">${escapeHtmlText(title)}</h2><ul>${visible.map((row) => `<li>${line(row, context(row), htmlLink, escapeHtmlText)}</li>`).join("")}</ul>${more ? `<p>${htmlLink(label, "/graph.md")}</p>` : ""}</section>`
    );
    markdown.push(
      `## ${title}`,
      "",
      ...visible.map(
        (row) => `- ${line(row, context(row), markdownLink, markdownText)}`
      ),
      "",
      ...(more ? [markdownLink(label, "/graph.md"), ""] : [])
    );
  }

  return {
    html:
      html.length === 0 ? "" : `<div id="relationships">${html.join("")}</div>`,
    markdown: markdown.length === 0 ? "" : `\n\n${markdown.join("\n")}`,
  };
};
