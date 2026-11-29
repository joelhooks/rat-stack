import type { Root } from "mdast";
import type { Plugin } from "unified";

import { MdfxDiagnostics } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";
import { inspectMdfx } from "./parse.ts";
import { project } from "./projections.ts";
import type { MdfxRegistry } from "./registry.ts";
import { rewrite, sourcePosition } from "./source.ts";
import type { Edit } from "./source.ts";

export { MdfxDiagnostics } from "./diagnostics.ts";

export type { MdfxDiagnostic } from "./diagnostics.ts";

export type {
  MdfxCallout,
  MdfxComponent,
  MdfxDocument,
  MdfxTone,
} from "./nodes.ts";

export type { MdfxFrontmatter } from "./source.ts";

export { parseMdfx } from "./parse.ts";

export type { MdfxOptions } from "./parse.ts";

export { mdfxPlainText } from "./projections.ts";

export { defineMdfxRegistry, mdfxRegistryFromSvelte } from "./registry.ts";

export type {
  MdfxBindings,
  MdfxChildren,
  MdfxDefinition,
  MdfxRegistry,
  MdfxSvelteComponent,
} from "./registry.ts";

export interface RemarkMdfxOptions {
  readonly registry: MdfxRegistry;
  readonly sourcePath?: string;
  readonly emit?: "svelte";
}

export const remarkMdfx: Plugin<[RemarkMdfxOptions], Root> =
  (options) => (tree, file) => {
    const { diagnostics, document } = inspectMdfx(file.toString(), {
      registry: options.registry,
      sourcePath: options.sourcePath ?? file.path ?? "<markdown>",
    });

    if (diagnostics.length > 0) {
      throw new MdfxDiagnostics({ diagnostics });
    }

    file.data.mdfxFrontmatter = document.frontmatter;
    tree.children =
      options.emit === "svelte"
        ? project(document.root.children, "svelte")
        : document.root.children;
  };

export interface MdfxChange {
  readonly line: number;
  readonly before: string;
  readonly after: string;
}

export interface MdfxConversion {
  readonly output: string;
  readonly changes: readonly MdfxChange[];
  readonly unconvertible: readonly MdfxDiagnostic[];
}

const protectPlaceholders = (
  source: string,
  placeholders: readonly { start: number; end: number }[]
): Edit[] => {
  if (placeholders.length === 0) {
    return [];
  }

  const existingRuns = new Set(
    Array.from(source.matchAll(/`+/gu), ([ticks]) => ticks.length)
  );

  let width = 1;

  while (existingRuns.has(width)) {
    width += 1;
  }

  const fence = "`".repeat(width);
  const groups: { start: number; end: number }[] = [];

  for (const placeholder of placeholders) {
    const previous = groups.at(-1);

    if (previous?.end === placeholder.start) {
      previous.end = placeholder.end;
    } else {
      groups.push({ ...placeholder });
    }
  }

  return groups.map(({ start, end }) => {
    const left = source[start - 1] === "`" ? "<!-- -->" : "";
    const right = source[end] === "`" ? "<!-- -->" : "";

    return {
      end,
      start,
      text: `${left}${fence}${source.slice(start, end)}${fence}${right}`,
    };
  });
};

export const svxToMdfx = (
  source: string,
  options: { readonly registry: MdfxRegistry; readonly sourcePath?: string }
): MdfxConversion => {
  const { diagnostics, placeholders } = inspectMdfx(source, {
    registry: options.registry,
    sourcePath: options.sourcePath ?? "<svx>",
  });

  const point = sourcePosition(source);

  const edits = protectPlaceholders(source, placeholders);

  return {
    changes: edits.map(({ end, start, text }) => ({
      after: text,
      before: source.slice(start, end),
      line: point(start).line,
    })),
    output: rewrite(source, edits).source,
    unconvertible: diagnostics.filter(({ code }) => code !== "Placeholder"),
  };
};
