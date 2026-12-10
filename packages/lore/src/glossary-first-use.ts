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

const compiledGlossaryPatterns = new WeakMap<
  readonly GlossaryTerm[],
  ReturnType<typeof glossaryPatterns>
>();

const patternsFor = (terms: readonly GlossaryTerm[]) => {
  const cached = compiledGlossaryPatterns.get(terms);

  if (cached !== undefined) {
    return cached;
  }

  const compiled = glossaryPatterns(terms);
  compiledGlossaryPatterns.set(terms, compiled);

  return compiled;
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
    patternsFor(terms),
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
