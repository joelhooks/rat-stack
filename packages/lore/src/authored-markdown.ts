import { MdfxDiagnostics } from "@rat-stack/mdfx";
import { Schema } from "effect";
import type { Root } from "mdast";

import { isBrainSource, parseBrainSourceSync } from "./brain-source.ts";
import { buildError, violation } from "./content-error.ts";
import {
  frontmatterData as legacyFrontmatterData,
  parseContentMarkdown,
  scanLeadingFrontmatterFence,
  visitContentNodes,
} from "./svx-ast.ts";

export const parseAuthoredMarkdown = (
  source: string,
  sourcePath: string
): Root =>
  isBrainSource(sourcePath)
    ? parseBrainSourceSync(source, sourcePath).root
    : parseContentMarkdown(source, sourcePath);

export const contentHeadings = (
  source: string,
  depth: number,
  sourcePath = "<inline>"
) => {
  const headings: string[] = [];
  visitContentNodes(parseAuthoredMarkdown(source, sourcePath), (node) => {
    if (node.type === "heading" && node.depth === depth) {
      let text = "";
      visitContentNodes(node, (child) => {
        if (child.type === "text" || child.type === "inlineCode") {
          text += child.value;
        }
      });
      headings.push(text);
    }
  });

  return headings;
};

export const frontmatterData = (source: string, sourcePath = "<inline>") => {
  if (!isBrainSource(sourcePath)) {
    return legacyFrontmatterData(source, sourcePath);
  }

  try {
    const fence = scanLeadingFrontmatterFence(source, sourcePath);

    return fence.yaml === undefined
      ? {}
      : parseBrainSourceSync(source.slice(0, fence.offset), sourcePath)
          .frontmatter;
  } catch (error) {
    if (!Schema.is(MdfxDiagnostics)(error)) {
      throw error;
    }

    const [issue] = error.diagnostics;

    throw buildError(
      "frontmatter YAML",
      `${sourcePath}:${issue?.line ?? 1}`,
      violation(
        "Invalid MDFX frontmatter.",
        "The metadata must be a YAML mapping without aliases.",
        "repair the YAML at this line.",
        error
      )
    );
  }
};
