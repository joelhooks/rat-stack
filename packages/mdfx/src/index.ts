import type { Root } from "mdast";
import type { Plugin } from "unified";

import { MdfxDiagnostics } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";
import { partialMdfxDocument } from "./nodes.ts";
import type { MdfxDocument, PartialMdfxDocument } from "./nodes.ts";
import { inspectSource } from "./parse.ts";
import type { MdfxOptions } from "./parse.ts";
import { project } from "./projections.ts";
import type { MdfxRegistry } from "./registry.ts";
import { rewrite, sourceOffset, sourcePosition } from "./source.ts";
import type { Edit } from "./source.ts";

export type { MdfxAnchor } from "./anchors.ts";

export { MdfxDiagnostics } from "./diagnostics.ts";

export type { MdfxDiagnostic } from "./diagnostics.ts";

export type {
  MdfxCallout,
  MdfxComponent,
  MdfxDocument,
  MdfxTone,
  PartialMdfxDocument,
} from "./nodes.ts";

export type { MdfxFrontmatter } from "./source.ts";

export { parseMdfx } from "./parse.ts";

export type { MdfxOptions } from "./parse.ts";

export { mdfxPlainText, rehypeMdfxEscape } from "./projections.ts";

export type { MdfxPlainTextOptions } from "./projections.ts";

export { defineMdfxRegistry, mdfxRegistryFromSvelte } from "./registry.ts";

export type {
  MdfxBindings,
  MdfxChildren,
  MdfxDefinition,
  MdfxRegistry,
  MdfxSvelteComponent,
} from "./registry.ts";

export type MdfxInspection =
  | {
      readonly valid: true;
      readonly document: MdfxDocument;
      readonly diagnostics: readonly [];
    }
  | {
      readonly valid: false;
      readonly partial?: PartialMdfxDocument;
      readonly diagnostics: readonly MdfxDiagnostic[];
    };

export const inspectMdfx = (
  source: string,
  options: MdfxOptions
): MdfxInspection => {
  const { diagnostics, document } = inspectSource(source, options);

  if (diagnostics.length === 0) {
    return { valid: true, document, diagnostics: [] };
  }

  if (diagnostics.every(({ code }) => code === "DuplicateAnchor")) {
    return {
      valid: false,
      diagnostics,
      partial: { ...document, [partialMdfxDocument]: true },
    };
  }

  return { valid: false, diagnostics };
};

export interface RemarkMdfxOptions {
  readonly registry: MdfxRegistry;
  readonly sourcePath?: string;
  readonly emit?: "svelte";
}

export const remarkMdfx: Plugin<[RemarkMdfxOptions], Root> =
  (options) => (tree, file) => {
    const { diagnostics, document } = inspectSource(file.toString(), {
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

const diagnosticKey = ({ line, column, code, message }: MdfxDiagnostic) =>
  JSON.stringify([line, column, code, message]);

export const svxToMdfx = (
  source: string,
  options: { readonly registry: MdfxRegistry; readonly sourcePath?: string }
): MdfxConversion => {
  const parseOptions = {
    registry: options.registry,
    sourcePath: options.sourcePath ?? "<svx>",
  };

  const { diagnostics, placeholders } = inspectSource(source, parseOptions);

  const point = sourcePosition(source);
  const offset = sourceOffset(source);

  const escapedAlerts = diagnostics.flatMap((entry) => {
    if (entry.code !== "BadAlert") {
      return [];
    }

    const start = offset(entry);

    return [{ start, end: start + 1, text: "\\[" }];
  });

  const edits = [
    ...protectPlaceholders(source, placeholders),
    ...escapedAlerts,
  ].toSorted((left, right) => left.start - right.start);

  if (edits.length === 0) {
    return { changes: [], output: source, unconvertible: diagnostics };
  }

  const { source: output, originalOffset } = rewrite(source, edits);
  const checked = inspectSource(output, parseOptions);
  const outputOffset = sourceOffset(output);

  const unconvertible = checked.diagnostics.map((entry) => {
    const { line, column } = point(originalOffset(outputOffset(entry)));

    return { ...entry, line, column };
  });

  const existing = new Set(diagnostics.map(diagnosticKey));

  const introducedFailure = unconvertible.some(
    (entry) => !existing.has(diagnosticKey(entry))
  );

  if (introducedFailure || checked.placeholders.length > 0) {
    return { changes: [], output: source, unconvertible: diagnostics };
  }

  return {
    changes: edits.map(({ end, start, text }) => ({
      after: text,
      before: source.slice(start, end),
      line: point(start).line,
    })),
    output,
    unconvertible,
  };
};
