import type { Nodes, Root, RootContent } from "mdast";

import { glossaryFirstUseWarnings } from "./glossary-first-use.ts";
import { buildLoreGraph } from "./graph.ts";
import type { LoreBuildPage } from "./graph.ts";
import {
  contentHeadings,
  contentLinks,
  htmlTokens,
  parseContentMarkdown,
  visitContentNodes,
} from "./svx-ast.ts";
import { checkWikiLink, resolveWikiLink } from "./wiki-links.ts";
import type { WikiDiagnostic, WikiTarget } from "./wiki-links.ts";
import {
  explicitAnchor,
  readWikiRefs,
  referenceCycles,
  selectBlockNodes,
  stripExplicitIds,
} from "./wiki-references.ts";

export {
  buildError,
  ContentBuildError,
  ContentRuleViolation,
  violation,
} from "./content-error.ts";

export type {
  GlossaryFirstUseWarning,
  GlossaryTerm,
} from "./glossary-first-use.ts";

export {
  glossaryFirstUseWarnings,
  glossaryFirstUseWarningText,
} from "./glossary-first-use.ts";

export {
  contentCodeSpans,
  contentHeadings,
  contentLinkHrefs,
  contentLinks,
  contentRoot,
  countHtmlElements,
  frontmatterData,
  htmlPlainText,
  htmlTokens,
  normalizeHtmlAttributeNewlines,
  parseContentMarkdown,
  scanLeadingFrontmatterFence,
  stringifyContentMarkdown,
  stringifySourceMarkdown,
  stripContentComments,
  stripHtmlComments,
  visitContentNodes,
} from "./svx-ast.ts";

export type { ContentLink, HtmlToken, SvxYaml } from "./svx-ast.ts";

export {
  backlinkContext,
  backlinkRoute,
  backlinksFor,
  buildBacklinkIndex,
} from "./wiki-backlinks.ts";

export type { BacklinkPage, BacklinkReference } from "./wiki-backlinks.ts";

export { checkWikiLink, resolveWikiLink } from "./wiki-links.ts";

export type { WikiDiagnostic, WikiLocation, WikiTarget } from "./wiki-links.ts";

export type { RefDependency, RefTarget, WikiRef } from "./wiki-references.ts";

export {
  decodeLegacyRef,
  readLegacyRefs,
  explicitAnchor,
  readWikiRefs,
  referenceCycles,
  refTarget,
  selectBlockNodes,
  stripExplicitIds,
} from "./wiki-references.ts";

export interface WikiSourcePage extends LoreBuildPage {
  readonly sourcePath: string;
}

interface BlockSpan {
  readonly start: number;
  readonly end: number;
}

const headingId = (heading: string) =>
  heading
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

const collectAnchors = (
  root: Root,
  file: string,
  diagnostics: WikiDiagnostic[]
) => {
  const anchors = new Set<string>();
  const blocks = new Map<string, BlockSpan>();

  const add = (id: string, line: number) => {
    if (anchors.has(id)) {
      diagnostics.push({
        file,
        line,
        what: `Duplicate wiki anchor ${id}.`,
        why: "A link or Ref must name exactly one location on its page.",
        fix: `rename the second \`${id}\` anchor in ${file}.`,
      });
    }

    anchors.add(id);
  };

  const paragraphAnchor = (
    node: Extract<Nodes, { type: "paragraph" }>,
    parent: Nodes | undefined,
    line: number
  ) => {
    const marker = node.children.at(-1);
    const text = marker?.type === "text" ? marker.value : "";
    const id = explicitAnchor.exec(text)?.groups?.id;

    const span =
      parent?.type === "listItem" && parent.children[0] === node
        ? parent.position
        : node.position;

    const start = span?.start.offset;
    const end = span?.end.offset;

    if (id !== undefined && start !== undefined && end !== undefined) {
      add(id, line);
      blocks.set(id, { start, end });
    } else if (/\{#[^\n]*$/u.test(text)) {
      diagnostics.push({
        file,
        line: marker?.position?.end.line ?? line,
        what: "Malformed explicit wiki anchor.",
        why: "An explicit anchor must end a paragraph or list item and start with a letter.",
        fix: "use the form `{#anchor-id}` at the end of the block.",
      });
    }
  };

  const visit = (node: Nodes, parent?: Nodes): void => {
    const line = node.position?.start.line ?? 1;

    if (node.type === "heading") {
      const parts: string[] = [];
      visitContentNodes(node, (child) => {
        if (child.type === "text" || child.type === "inlineCode") {
          parts.push(child.value);
        }
      });
      const id = headingId(parts.join(""));

      if (id !== "") {
        add(id, line);
      }
    } else if (node.type === "html") {
      for (const { attributes, start } of htmlTokens(node.value)) {
        if (attributes.id !== undefined) {
          add(
            attributes.id,
            line + node.value.slice(0, start).split("\n").length - 1
          );
        }
      }
    } else if (node.type === "paragraph") {
      paragraphAnchor(node, parent, line);
    }

    if ("children" in node) {
      for (const child of node.children) {
        visit(child, node);
      }
    }
  };

  visit(root);

  return { anchors, blocks };
};

export interface WikiTransclusion {
  readonly from: string;
  readonly to: string;
  readonly target: string;
  readonly start: number;
  readonly end: number;
  readonly nodes: readonly RootContent[];
  readonly childStarts: readonly number[];
}

const canonicalRoute =
  /^\/(?:[a-z0-9][a-z0-9._~-]*(?:\/[a-z0-9][a-z0-9._~-]*)*)?$/u;

const readWikiPages = (
  input: readonly WikiSourcePage[],
  diagnostics: WikiDiagnostic[]
) =>
  new Map(
    input.flatMap((page) => {
      try {
        const root = parseContentMarkdown(page.text, page.sourcePath);

        const { references, diagnostics: refProblems } = readWikiRefs(
          root,
          page.sourcePath,
          true
        );

        diagnostics.push(...refProblems);

        return [
          [
            page.routePath,
            {
              page,
              root,
              references,
              ...collectAnchors(root, page.sourcePath, diagnostics),
            },
          ],
        ] as const;
      } catch (error) {
        diagnostics.push({
          file: page.sourcePath,
          line: 1,
          what: error instanceof Error ? error.message : "Invalid wiki source.",
          why: "The compiler needs valid Markdown and a complete frontmatter fence.",
          fix: `repair the source in ${page.sourcePath}.`,
        });

        return [];
      }
    })
  );

type WikiPages = ReturnType<typeof readWikiPages>;

const validateRoutes = (
  sources: readonly WikiSourcePage[],
  pages: WikiPages,
  redirects: ReadonlyMap<string, string>,
  origin: string,
  diagnostics: WikiDiagnostic[]
) => {
  const routes = new Set<string>();

  for (const { routePath, sourcePath } of sources) {
    if (
      !canonicalRoute.test(routePath) ||
      routes.has(routePath) ||
      redirects.has(routePath)
    ) {
      diagnostics.push({
        file: sourcePath,
        line: 1,
        what: `Invalid or duplicate wiki route ${routePath}.`,
        why: "Each published page needs its own canonical path, distinct from redirects.",
        fix: "choose a unique absolute route such as `/wiki/new-page`.",
      });
    }

    routes.add(routePath);
  }

  for (const [from, destination] of redirects) {
    const target = resolveWikiLink(destination, from, origin);
    const page = target === undefined ? undefined : pages.get(target.route);

    if (
      !canonicalRoute.test(from) ||
      page === undefined ||
      (target !== undefined &&
        target.fragment !== "" &&
        !page.anchors.has(target.fragment))
    ) {
      diagnostics.push({
        file: from,
        line: 1,
        what: `Invalid redirect ${from} → ${destination}.`,
        why: "A redirect must reach a published page and anchor without a redirect chain.",
        fix: "change the redirect destination to an existing, canonical wiki path.",
      });
    }
  }
};

const followRedirect = (
  direct: WikiTarget,
  redirects: ReadonlyMap<string, string>,
  origin: string
): WikiTarget => {
  const destination = redirects.get(direct.route);

  const resolved =
    destination === undefined
      ? undefined
      : resolveWikiLink(destination, direct.route, origin);

  if (resolved === undefined) {
    return direct;
  }

  return {
    route: resolved.route,
    fragment: resolved.fragment || direct.fragment,
  };
};

type PageEntry = NonNullable<ReturnType<WikiPages["get"]>>;

const selectTransclusion = (
  targetPage: PageEntry,
  id: string
):
  | { nodes: readonly RootContent[]; children: PageEntry["references"] }
  | undefined => {
  if (id === "") {
    return {
      nodes: structuredClone(
        targetPage.root.children.filter(({ type }) => type !== "yaml")
      ),
      children: targetPage.references,
    };
  }

  const span = targetPage.blocks.get(id);

  const nodes =
    span === undefined ? undefined : selectBlockNodes(targetPage.root, span);

  if (nodes === undefined || span === undefined) {
    return undefined;
  }

  const definitions = targetPage.root.children.filter(
    ({ type }) => type === "definition"
  );

  return {
    nodes: [...nodes, ...structuredClone(definitions)],
    children: targetPage.references.filter(
      ({ start, end }) => start >= span.start && end <= span.end
    ),
  };
};

export const compileWiki = (input: {
  readonly pages: readonly WikiSourcePage[];
  readonly origin: string;
  readonly redirects?: ReadonlyMap<string, string>;
}) => {
  const diagnostics: WikiDiagnostic[] = [];
  const pages = readWikiPages(input.pages, diagnostics);
  const redirects = input.redirects ?? new Map<string, string>();

  validateRoutes(input.pages, pages, redirects, input.origin, diagnostics);

  const glossary = pages.get("/glossary");

  const terms =
    glossary === undefined
      ? []
      : contentHeadings(glossary.page.text, 2).map((term) => ({
          term,
          routePath: `/glossary#${headingId(term)}`,
        }));

  const contexts = new Map<string, Map<string, string>>();
  const transclusions: WikiTransclusion[] = [];

  const dependencies = new Map<
    string,
    { file: string; line: number; to: string }[]
  >();

  const edge = (from: string, to: string, context: string) => {
    if (from === to) {
      return;
    }

    const incoming = contexts.get(to) ?? new Map<string, string>();

    if ((incoming.get(from) ?? "") === "") {
      incoming.set(from, context);
    }

    contexts.set(to, incoming);
  };

  for (const [route, { page, root, references }] of pages) {
    for (const { href, line, context } of contentLinks(root, false, true)) {
      const direct = resolveWikiLink(href, route, input.origin);

      if (direct === undefined) {
        continue;
      }

      const target = followRedirect(direct, redirects, input.origin);
      const targetPage = pages.get(target.route);

      const issue = checkWikiLink(
        href,
        target,
        { file: page.sourcePath, line },
        targetPage !== undefined,
        targetPage?.anchors
      );

      if (issue === undefined) {
        edge(route, target.route, context);
      } else {
        diagnostics.push(
          targetPage === undefined
            ? { ...issue, what: `Internal link ${href} ${issue.what}` }
            : issue
        );
      }
    }

    if (route !== "/glossary") {
      for (const warning of glossaryFirstUseWarnings(
        page.sourcePath,
        page.text,
        terms
      )) {
        diagnostics.push({
          file: warning.file,
          line: warning.line,
          what: `Glossary first use of ${warning.term} needs a definition or link.`,
          why: "A reader meeting the term for the first time needs to know what it means.",
          fix: `link the first use as \`[${warning.term}](${warning.target})\` or define it in the same sentence.`,
        });
      }
    }

    for (const ref of references) {
      const { route: to, fragment: id } = followRedirect(
        { route: ref.target.page || route, fragment: ref.target.id },
        redirects,
        input.origin
      );

      const targetPage = pages.get(to);

      const selection =
        targetPage === undefined
          ? undefined
          : selectTransclusion(targetPage, id);

      if (selection === undefined) {
        diagnostics.push({
          file: ref.file,
          line: ref.line,
          what: `Missing Ref target ${to}${id === "" ? "" : `#${id}`}.`,
          why: "A Ref quotes a page or explicitly named block that must exist.",
          fix: "restore the target or point the `<Ref>` to a published page or explicit block.",
        });
        continue;
      }

      const { nodes, children } = selection;

      stripExplicitIds(nodes);
      transclusions.push({
        from: route,
        to,
        target: id,
        start: ref.start,
        end: ref.end,
        nodes,
        childStarts: children.map(({ start }) => start),
      });
      dependencies.set(
        `${route}:${ref.start}`,
        children.map(({ start }) => ({
          file: ref.file,
          line: ref.line,
          to: `${to}:${start}`,
        }))
      );
      edge(route, to, "");
    }
  }

  diagnostics.push(...referenceCycles(dependencies));

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics } as const;
  }

  const links = [...contexts].flatMap(([to, incoming]) =>
    [...incoming.keys()].map((from) => ({ from, to }))
  );

  return {
    ok: true,
    snapshot: buildLoreGraph({ pages: input.pages, links }),
    backlinks: contexts,
    transclusions,
  } as const;
};
