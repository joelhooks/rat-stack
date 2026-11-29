import { Result, Schema } from "effect";
import type { Nodes, Root } from "mdast";

import type { WikiDiagnostic } from "./wiki-links.ts";
import type { RefDependency } from "./wiki-references.ts";

export const wikiCompilerLimits = Object.freeze({
  pages: 1024,
  sourceUnits: 4_000_000,
  pageUnits: 128_000,
  depth: 64,
  glossaryTerms: 256,
  dependencyEdges: 100_000,
  quotedUnits: 4_000_000,
  diagnostics: 64,
});

export type WikiCompilerLimits = {
  readonly [Key in keyof typeof wikiCompilerLimits]: number;
};

export type WikiCompilerOverrides = {
  readonly [Key in keyof WikiCompilerLimits]?: number | undefined;
};

export class InvalidWikiCompilerLimit extends Schema.TaggedError<
  InvalidWikiCompilerLimit,
  { readonly brand: unique symbol }
>()("InvalidWikiCompilerLimit", {
  limit: Schema.String,
  value: Schema.String,
}) {}

const lowerLimit = (maximum: number, override: number | undefined) =>
  Math.min(maximum, override ?? maximum);

const normalizedLimits = (
  input: WikiCompilerOverrides | undefined
): WikiCompilerLimits => ({
  pages: lowerLimit(wikiCompilerLimits.pages, input?.pages),
  sourceUnits: lowerLimit(wikiCompilerLimits.sourceUnits, input?.sourceUnits),
  pageUnits: lowerLimit(wikiCompilerLimits.pageUnits, input?.pageUnits),
  depth: lowerLimit(wikiCompilerLimits.depth, input?.depth),
  glossaryTerms: lowerLimit(
    wikiCompilerLimits.glossaryTerms,
    input?.glossaryTerms
  ),
  dependencyEdges: lowerLimit(
    wikiCompilerLimits.dependencyEdges,
    input?.dependencyEdges
  ),
  quotedUnits: lowerLimit(wikiCompilerLimits.quotedUnits, input?.quotedUnits),
  diagnostics: Math.max(
    1,
    lowerLimit(wikiCompilerLimits.diagnostics, input?.diagnostics)
  ),
});

export const compilerLimits = (input: WikiCompilerOverrides | undefined) => {
  for (const [limit, value] of Object.entries(input ?? {})) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      return Result.fail(
        new InvalidWikiCompilerLimit({ limit, value: String(value) })
      );
    }
  }

  return Result.succeed(normalizedLimits(input));
};

export const budgetIssue = (
  file: string,
  line: number,
  budget: string,
  actual: number,
  limit: number
): WikiDiagnostic => ({
  file,
  line,
  severity: "error",
  what: `Wiki candidate exceeds the ${budget} limit: ${actual} > ${limit}.`,
  why: "Compiling this candidate could exhaust a Worker's memory or CPU budget.",
  fix: "simplify the source or reduce repeated transclusions before retrying.",
});

export const sourceBudgetIssue = (
  pages: readonly { readonly sourcePath: string; readonly text: string }[],
  limits: WikiCompilerLimits
) => {
  let units = 0;

  for (const [index, page] of pages.entries()) {
    if (index >= limits.pages) {
      return budgetIssue(
        page.sourcePath,
        1,
        "page count",
        pages.length,
        limits.pages
      );
    }

    if (page.text.length > limits.pageUnits) {
      return budgetIssue(
        page.sourcePath,
        1,
        "source units per page",
        page.text.length,
        limits.pageUnits
      );
    }

    units += page.text.length;

    if (units > limits.sourceUnits) {
      return budgetIssue(
        page.sourcePath,
        1,
        "cumulative source units",
        units,
        limits.sourceUnits
      );
    }
  }

  return null;
};

export const depthBudgetIssue = (root: Root, file: string, limit: number) => {
  const pending: { readonly node: Nodes; readonly depth: number }[] = [
    { node: root, depth: 0 },
  ];

  while (pending.length > 0) {
    const next = pending.pop();

    if (next === undefined) {
      break;
    }

    if (next.depth > limit) {
      return budgetIssue(
        file,
        next.node.position?.start.line ?? 1,
        "AST depth",
        next.depth,
        limit
      );
    }

    if ("children" in next.node) {
      for (let index = next.node.children.length - 1; index >= 0; index -= 1) {
        const child = next.node.children[index];

        if (child !== undefined) {
          pending.push({ node: child, depth: next.depth + 1 });
        }
      }
    }
  }

  return null;
};

export interface QuotedSource {
  readonly file: string;
  readonly line: number;
  readonly units: number;
}

export const expansionBudgetIssue = (
  order: readonly string[],
  graph: ReadonlyMap<string, readonly RefDependency[]>,
  quotes: ReadonlyMap<string, QuotedSource>,
  limit: number
) => {
  const expanded = new Map<string, number>();
  let total = 0;

  for (const key of order) {
    const quote = quotes.get(key);

    if (quote === undefined) {
      continue;
    }

    let { units } = quote;

    for (const { to } of graph.get(key) ?? []) {
      units += expanded.get(to) ?? 0;

      if (units > limit) {
        return budgetIssue(
          quote.file,
          quote.line,
          "expanded quote units",
          units,
          limit
        );
      }
    }

    expanded.set(key, units);
    total += units;

    if (total > limit) {
      return budgetIssue(
        quote.file,
        quote.line,
        "cumulative expanded quote units",
        total,
        limit
      );
    }
  }

  return null;
};
