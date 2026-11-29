import { Result, Schema } from "effect";
import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseDocument } from "yaml";

import { diagnostic } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";

type Node = Root | RootContent;

type Position = NonNullable<Node["position"]>;

type Point = Position["start"];

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();

export const parseMarkdown = (source: string): Root => markdown.parse(source);

export const visit = (node: Node, each: (node: Node) => void): void => {
  each(node);

  if ("children" in node) {
    for (const child of node.children) {
      visit(child, each);
    }
  }
};

const lineStarts = (source: string) => [
  0,
  ...Array.from(
    source.matchAll(/\r\n|[\r\n]/gu),
    (match) => match.index + match[0].length
  ),
];

export const sourcePosition = (source: string) => {
  const starts = lineStarts(source);

  return (offset: number): Point => {
    let lower = 0;
    let upper = starts.length;

    while (lower + 1 < upper) {
      const middle = Math.floor((lower + upper) / 2);

      if ((starts[middle] ?? 0) <= offset) {
        lower = middle;
      } else {
        upper = middle;
      }
    }

    return {
      column: offset - (starts[lower] ?? 0) + 1,
      line: lower + 1,
      offset,
    };
  };
};

const FrontmatterMapping = Schema.Record(Schema.String, Schema.Json);

export type MdfxFrontmatter = Readonly<typeof FrontmatterMapping.Type>;

interface Frontmatter {
  readonly body: string;
  readonly frontmatter: MdfxFrontmatter;
  readonly diagnostics: readonly MdfxDiagnostic[];
}

const maskFrontmatter = (source: string, end: number): string =>
  source
    .slice(0, end)
    .replaceAll(/[^\r\n]+/gu, (line) => " ".repeat(line.length)) +
  source.slice(end);

export const readFrontmatter = (
  source: string,
  sourcePath: string
): Frontmatter => {
  const opener = /^---[\t ]*(?:\r\n|\n|\r)/u.exec(source);

  if (!opener) {
    return { body: source, diagnostics: [], frontmatter: {} };
  }

  const contentStart = opener[0].length;

  const closer = /(?:^|\r\n|[\n\r])---[\t ]*(?=\r\n|[\n\r]|$)/u.exec(
    source.slice(contentStart)
  );

  if (!closer) {
    return {
      body: maskFrontmatter(source, contentStart),
      diagnostics: [
        diagnostic(
          "BadFrontmatter",
          sourcePath,
          1,
          "Unclosed YAML frontmatter",
          "The opening delimiter needs a closing delimiter",
          "add a line containing `---` or use `***` for a thematic break"
        ),
      ],
      frontmatter: {},
    };
  }

  const contentEnd = contentStart + closer.index + closer[0].indexOf("---");
  const bodyStart = contentStart + closer.index + closer[0].length;
  const body = maskFrontmatter(source, bodyStart);

  const document = parseDocument(source.slice(contentStart, contentEnd));

  if (document.errors.length > 0) {
    const point = sourcePosition(source);

    return {
      body,
      diagnostics: document.errors.map((error) =>
        diagnostic(
          "BadFrontmatter",
          sourcePath,
          point(contentStart + error.pos[0]).line,
          `Invalid YAML (${error.code})`,
          "Frontmatter must parse as a YAML mapping",
          "repair the YAML at this line"
        )
      ),
      frontmatter: {},
    };
  }

  try {
    const value: unknown = document.toJS({ maxAliasCount: 0 });

    const decoded = Schema.decodeUnknownResult(FrontmatterMapping)(value ?? {});

    if (Result.isSuccess(decoded)) {
      return { body, diagnostics: [], frontmatter: decoded.success };
    }
  } catch {
    return {
      body,
      diagnostics: [
        diagnostic(
          "BadFrontmatter",
          sourcePath,
          2,
          "Could not read YAML frontmatter",
          "Frontmatter must be a mapping without aliases",
          "replace aliases with their YAML values"
        ),
      ],
      frontmatter: {},
    };
  }

  return {
    body,
    diagnostics: [
      diagnostic(
        "BadFrontmatter",
        sourcePath,
        2,
        "Invalid YAML frontmatter",
        "Frontmatter must be a mapping",
        "use `key: value` entries"
      ),
    ],
    frontmatter: {},
  };
};

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export const rewrite = (source: string, edits: readonly Edit[]) => {
  const pieces: string[] = [];
  const regions: { start: number; end: number; original: Edit }[] = [];
  let cursor = 0;
  let delta = 0;

  for (const edit of edits) {
    pieces.push(source.slice(cursor, edit.start), edit.text);
    regions.push({
      end: edit.start + delta + edit.text.length,
      original: edit,
      start: edit.start + delta,
    });
    delta += edit.text.length - (edit.end - edit.start);
    cursor = edit.end;
  }

  pieces.push(source.slice(cursor));

  return {
    source: pieces.join(""),
    originalOffset: (offset: number) => {
      let lower = 0;
      let upper = regions.length;

      while (lower < upper) {
        const middle = Math.floor((lower + upper) / 2);
        const region = regions[middle];

        if (region && region.start <= offset) {
          lower = middle + 1;
        } else {
          upper = middle;
        }
      }

      const region = regions[lower - 1];

      if (!region) {
        return offset;
      }

      return offset < region.end
        ? region.original.start
        : region.original.end + offset - region.end;
    },
  };
};
