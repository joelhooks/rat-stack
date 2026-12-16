import type { Nodes } from "mdast";

import { parseAuthoredMarkdown } from "./authored-markdown.ts";

export interface GlossaryTerm {
  readonly term: string;
  readonly routePath: string;
}

interface ProsePart {
  readonly text: string;
  readonly linked: boolean;
}

export interface GlossaryFirstUseWarning {
  readonly file: string;
  readonly line: number;
  readonly term: string;
  readonly target: string;
}

const excluded = new Set(["blockquote", "code", "inlineCode", "table", "yaml"]);

const proseParts = (node: Nodes, linked = false): readonly ProsePart[] => {
  if (excluded.has(node.type)) {
    return [];
  }

  if (node.type === "text") {
    return [{ linked, text: node.value }];
  }

  return "children" in node
    ? node.children.flatMap((child) =>
        proseParts(
          child,
          linked || node.type === "link" || node.type === "linkReference"
        )
      )
    : [];
};

export const glossaryPatterns = (terms: readonly GlossaryTerm[]) =>
  terms.map((entry) => ({
    entry,
    pattern: new RegExp(
      `(?<![\\p{L}\\p{N}_])${entry.term.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\p{L}\\p{N}_])`,
      /^\p{Lu}{2,}$/u.test(entry.term) ? "u" : "iu"
    ),
  }));

export const scanGlossaryFirstUse = (
  file: string,
  root: Nodes,
  patterns: ReturnType<typeof glossaryPatterns>,
  warn: (warning: GlossaryFirstUseWarning) => void
): void => {
  const seen = new Set<string>();

  const visit = (node: Nodes): void => {
    if (excluded.has(node.type)) {
      return;
    }

    if (node.type === "paragraph") {
      const parts = proseParts(node);
      const text = parts.map((part) => part.text).join("");

      for (const { entry, pattern } of patterns) {
        const key = entry.term.toLowerCase();

        if (seen.has(key)) {
          continue;
        }

        const match = pattern.exec(text);

        if (match === null) {
          continue;
        }

        seen.add(key);
        let offset = 0;

        const linked = parts.some((part) => {
          const contains =
            match.index >= offset && match.index < offset + part.text.length;

          offset += part.text.length;

          return contains && part.linked;
        });

        const defined = /^\s*(?:is\b|are\b|means\b|refers to\b|:)/iu.test(
          text.slice(match.index + match[0].length)
        );

        if (!linked && !defined) {
          warn({
            file,
            line: node.position?.start.line ?? 1,
            target: entry.routePath,
            term: entry.term,
          });
        }
      }

      return;
    }

    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };

  visit(root);
};

export const glossaryFirstUseWarnings = (
  file: string,
  source: string,
  terms: readonly GlossaryTerm[]
): readonly GlossaryFirstUseWarning[] => {
  const warnings: GlossaryFirstUseWarning[] = [];
  scanGlossaryFirstUse(
    file,
    parseAuthoredMarkdown(source, file),
    glossaryPatterns(terms),
    (warning) => {
      warnings.push(warning);
    }
  );

  return warnings;
};

export const glossaryFirstUseWarningText = (
  warning: GlossaryFirstUseWarning
): string =>
  `${warning.file}:${warning.line}: glossary first use: "${warning.term}" needs a definition or link (${warning.target}). A reader meeting the term for the first time needs to know what it means. Fix: link the first use as \`[${warning.term}](${warning.target})\`, or define the term in the same sentence.`;

export const glossarySlug = (term: string) =>
  term
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

export const firstUseLinker = (
  terms: readonly GlossaryTerm[],
  route: string
) => {
  const seen = new Set<string>();

  const byName = new Map(
    terms.map((entry) => [entry.term.toLowerCase(), entry])
  );

  const names = [...byName.keys()]
    .toSorted((a, b) => b.length - a.length)
    .map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"));

  const matches = new RegExp(
    String.raw`(?:https?://|www\.)\S+|(?<![\p{L}\p{M}\p{N}_])(?:${names.join("|")})(?![\p{L}\p{M}\p{N}_])`,
    "giu"
  );

  return (
    text: string,
    link: (label: string, href: string, start: number) => string
  ) =>
    names.length === 0 || route === "/glossary"
      ? text
      : text.replaceAll(matches, (label, start: number) => {
          const entry = byName.get(label.toLowerCase());

          if (
            entry === undefined ||
            entry.routePath === route ||
            seen.has(entry.term) ||
            (/^\p{Lu}{2,}$/u.test(entry.term) && entry.term !== label)
          ) {
            return label;
          }

          seen.add(entry.term);

          return link(label, `/glossary#${glossarySlug(entry.term)}`, start);
        });
};

export const linkGlossaryMarkdown = (
  source: string,
  terms: readonly GlossaryTerm[],
  route: string
) => {
  const weave = firstUseLinker(terms, route);
  const output: string[] = [];
  let cursor = 0;
  let protectedDepth = 0;

  const visit = (node: Nodes): void => {
    if (node.type === "html") {
      if (/^<\/(?:a|code|pre|script|style|h[1-6])\s*>/iu.test(node.value)) {
        protectedDepth = Math.max(0, protectedDepth - 1);
      } else if (
        /^<(?:a|code|pre|script|style|h[1-6])(?:\s[^>]*)?>$/iu.test(node.value)
      ) {
        protectedDepth += 1;
      }

      return;
    }

    if (
      node.type === "heading" ||
      node.type === "link" ||
      node.type === "linkReference"
    ) {
      return;
    }

    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (
      node.type === "text" &&
      protectedDepth === 0 &&
      start !== undefined &&
      end !== undefined
    ) {
      const raw = source.slice(start, end);

      const linked = weave(
        raw,
        (label, href) => `[${label.replaceAll(/[[\]]/gu, "\\$&")}](${href})`
      );

      if (raw !== linked) {
        output.push(source.slice(cursor, start), linked);
        cursor = end;
      }
    }

    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };

  const root = parseAuthoredMarkdown(source, "published.md");

  const generated = new Set([
    "Sources",
    "Lore on this page",
    "Unlinked mentions",
    "Connections",
    "Referenced by",
    "People & projects",
    "Glossary terms",
    "Relationships",
  ]);

  let skip = false;

  for (const node of root.children) {
    if (node.type === "heading" && node.depth <= 2) {
      const [title] = node.children;
      skip =
        node.depth === 2 &&
        title?.type === "text" &&
        generated.has(title.value);
    }

    if (!skip) {
      visit(node);
    }
  }

  return output.join("") + source.slice(cursor);
};
