import { Result, Schema } from "effect";
import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseDocument, visit as visitYaml } from "yaml";

import { diagnostic } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";

type Node = Root | RootContent;

type Position = NonNullable<Node["position"]>;

type Point = Position["start"];

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();

export const visit = (node: Node, each: (node: Node) => void): void => {
  each(node);

  if ("children" in node) {
    for (const child of node.children) {
      visit(child, each);
    }
  }
};

export const parseMarkdown = (source: string): Root => {
  if (!source.startsWith("\uFEFF")) {
    return markdown.parse(source);
  }

  const root = markdown.parse(source.slice(1));
  visit(root, (node) => {
    if (node.position) {
      for (const point of [node.position.start, node.position.end]) {
        point.offset = (point.offset ?? 0) + 1;

        if (point.line === 1) {
          point.column += 1;
        }
      }
    }
  });

  return root;
};

const lineStarts = (source: string) => [
  0,
  ...Array.from(
    source.matchAll(/\r\n|[\r\n]/gu),
    (match) => match.index + match[0].length
  ),
];

export const sourceOffset = (source: string) => {
  const starts = lineStarts(source);

  return ({ line, column }: Pick<Point, "line" | "column">): number =>
    (starts[line - 1] ?? 0) + column - 1;
};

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
  const opener = /^\uFEFF?---[\t ]*(?:\r\n|\n|\r)/u.exec(source);

  if (!opener) {
    return { body: source, diagnostics: [], frontmatter: {} };
  }

  const point = sourcePosition(source);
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
          point(source.startsWith("\uFEFF") ? 1 : 0),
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

  const yaml = source.slice(contentStart, contentEnd);
  const document = parseDocument(yaml);

  if (document.errors.length > 0) {
    const lastCharacter = Math.max(0, yaml.trimEnd().length - 1);

    return {
      body,
      diagnostics: document.errors.map((error) =>
        diagnostic(
          "BadFrontmatter",
          sourcePath,
          point(contentStart + Math.min(error.pos[0], lastCharacter)),
          `Invalid YAML (${error.code})`,
          "Frontmatter must parse as a YAML mapping",
          "repair the YAML at this line"
        )
      ),
      frontmatter: {},
    };
  }

  const aliases: MdfxDiagnostic[] = [];
  visitYaml(document, {
    Alias(_key, node) {
      aliases.push(
        diagnostic(
          "BadFrontmatter",
          sourcePath,
          point(contentStart + (node.range?.[0] ?? 0)),
          "Unsupported YAML alias",
          "Frontmatter has no alias expansion",
          "replace the alias with its YAML value"
        )
      );
    },
  });

  if (aliases.length > 0) {
    return { body, diagnostics: aliases, frontmatter: {} };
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
          point(contentStart + (document.contents?.range?.[0] ?? 0)),
          "Could not read YAML frontmatter",
          "Frontmatter must convert to JSON-compatible values",
          "use literal YAML maps, sequences and scalars"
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
        point(contentStart + (document.contents?.range?.[0] ?? 0)),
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
