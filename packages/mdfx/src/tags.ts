import { Parser } from "htmlparser2";
import type { Root } from "mdast";

import type { AnchorMarker } from "./anchors.ts";
import { parseMarkdown, rewrite, visit } from "./source.ts";
import type { Edit } from "./source.ts";

interface Range {
  readonly start: number;
  readonly end: number;
}

interface Tag extends Range {
  readonly name: string;
  readonly spelling: string;
  readonly ownLine: boolean;
  readonly indent: string;
  readonly escaped: boolean;
  readonly closing: boolean;
  readonly forbidden: boolean;
}

const escaped = (source: string, offset: number): boolean => {
  let i = offset - 1;

  while (i >= 0 && source[i] === "\\") {
    i -= 1;
  }

  return (offset - i - 1) % 2 === 1;
};

const tagCandidates = (source: string): Tag[] => {
  const tags: Tag[] = [];

  const trailingSpace = /[\t ]*(?:[\r\n]|$)/uy;
  const firstColumn = source.startsWith("\uFEFF") ? 1 : 0;
  let lineStart = firstColumn;
  let newline = 0;
  const lineEnd = /\r\n|[\r\n]/gu;

  const pattern =
    /<(?<slash>\/?)(?<name>[A-Z][a-zA-Z0-9:_-]*|[sS][cC][rR][iI][pP][tT]|[sS][tT][yY][lL][eE]|svelte:[a-z]+)(?=[\t />{\r\n]|$)(?:(?:"[^"\r\n]*"|'[^'\r\n]*'|[^<>"'\r\n])*>)?/gu;

  for (const match of source.matchAll(pattern)) {
    const [spelling] = match;
    const { slash, name } = match.groups ?? {};

    if (name === undefined) {
      continue;
    }

    const start = match.index;
    const end = start + spelling.length;

    while (newline <= start) {
      lineStart = Math.max(firstColumn, lineEnd.lastIndex);
      newline = lineEnd.exec(source)?.index ?? Infinity;
    }

    const indent = start - lineStart <= 3 ? source.slice(lineStart, start) : "";
    trailingSpace.lastIndex = end;

    const ownLine =
      start - lineStart <= 3 &&
      /^ *$/u.test(indent) &&
      trailingSpace.test(source);

    const forbidden = /^(?:script|style|svelte:[a-z]+)$/iu.test(name);

    tags.push({
      closing: slash === "/",
      end,
      escaped: escaped(source, start),
      forbidden,
      indent,
      name,
      ownLine,
      spelling,
      start,
    });
  }

  return tags;
};

export const marker = "<?mdfx-break?>";

const linkTail = (
  source: string,
  start: number,
  end: number
): number | undefined => {
  const tailStart = source.slice(start, end).indexOf("](");

  return tailStart === -1 ? undefined : start + tailStart + 2;
};

const isLink = (
  node: Root["children"][number] | Root
): node is Extract<Root["children"][number], { type: "image" | "link" }> =>
  node.type === "image" || node.type === "link";

const markdownRanges = (
  tree: Root,
  { source, originalOffset }: ReturnType<typeof rewrite>
) => {
  const literal: Range[] = [];
  const html: Range[] = [];
  const prose: Range[] = [];
  visit(tree, (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (start === undefined || end === undefined) {
      return;
    }

    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      node.type === "definition"
    ) {
      literal.push({ end: originalOffset(end), start: originalOffset(start) });
    } else if (node.type === "html" && node.value.startsWith("<!--")) {
      const close = node.value.indexOf("-->");
      literal.push({
        end: originalOffset(close === -1 ? end : start + close + 3),
        start: originalOffset(start),
      });
    } else if (node.type === "html" && node.value.trim() !== marker) {
      html.push({ start: originalOffset(start), end: originalOffset(end) });
    } else if (node.type === "text") {
      prose.push({ start: originalOffset(start), end: originalOffset(end) });
    } else if (isLink(node)) {
      const labelEnd =
        node.type === "link"
          ? node.children.at(-1)?.position?.end.offset
          : undefined;

      const tailStart = linkTail(source, labelEnd ?? start, end);

      if (tailStart !== undefined) {
        literal.push({
          start: originalOffset(tailStart),
          end: originalOffset(end),
        });
      }
    }
  });

  return { literal, html, prose };
};

export const offsetIn = (ranges: readonly Range[]) => {
  const ordered = ranges.toSorted((left, right) => left.start - right.start);
  let end = 0;

  const ends = ordered.map((range) => {
    end = Math.max(end, range.end);

    return end;
  });

  return (offset: number): boolean => {
    let lower = 0;
    let upper = ordered.length;

    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);

      if ((ordered[middle]?.start ?? Infinity) <= offset) {
        lower = middle + 1;
      } else {
        upper = middle;
      }
    }

    return (ends[lower - 1] ?? 0) > offset;
  };
};

const closingCodeTags = (candidates: readonly Tag[]) => {
  const next = new Map<string, number>();
  const closingAt = new Map<number, number>();

  for (const tag of candidates.toReversed()) {
    const name = tag.name.toLowerCase();

    if (name !== "script" && name !== "style") {
      continue;
    }

    if (tag.closing) {
      next.set(name, tag.start);
    } else {
      const close = next.get(name);

      if (close !== undefined) {
        closingAt.set(tag.start, close);
      }
    }
  }

  return closingAt;
};

const findBraces = (source: string, skip: (offset: number) => boolean) => {
  const expressions: Range[] = [];
  const anchorMarkers: AnchorMarker[] = [];
  const braces: number[] = [];
  const markerAt = /\{#(?<id>[^{}\r\n]*)\}/uy;
  let anchorEnd = 0;

  for (const match of source.matchAll(/[{}]/gu)) {
    const { index } = match;

    if (index < anchorEnd || escaped(source, index) || skip(index)) {
      continue;
    }

    if (match[0] === "{") {
      markerAt.lastIndex = index;
      const id = markerAt.exec(source)?.groups?.id;

      if (
        id !== undefined &&
        !/^(?:if|each|await|key|snippet)[\t ]/u.test(id)
      ) {
        anchorEnd = markerAt.lastIndex;
        anchorMarkers.push({ start: index, id });
      } else {
        braces.push(index);
      }
    } else {
      const start = braces.pop();

      if (start !== undefined && braces.length === 0) {
        expressions.push({ start, end: index + 1 });
      }
    }
  }

  for (const start of braces) {
    if (/[#:/@]/u.test(source.charAt(start + 1))) {
      expressions.push({ start, end: start + 2 });
    }
  }

  return { anchorMarkers, expressions };
};

export const inspectSyntax = (source: string) => {
  const candidates = tagCandidates(source);

  const marked = rewrite(
    source,
    candidates.flatMap((tag) => {
      if (tag.escaped) {
        return [];
      }

      if (tag.forbidden) {
        return [{ end: tag.start + 1, start: tag.start, text: "_" }];
      }

      return tag.ownLine
        ? [markerEdit(tag)]
        : [{ end: tag.start + 1, start: tag.start, text: "X" }];
    })
  );

  const { literal, html, prose } = markdownRanges(
    parseMarkdown(marked.source),
    marked
  );

  const isLiteral = offsetIn(literal);
  const isHtml = offsetIn(html);
  const isProse = offsetIn(prose);
  const closingAt = closingCodeTags(candidates);

  const codeBodies: Range[] = [];
  const tags: Tag[] = [];
  let ignoredUntil = 0;

  for (const tag of candidates) {
    const escapedAsText = tag.escaped && !(tag.forbidden && isHtml(tag.start));

    if (tag.start < ignoredUntil || isLiteral(tag.start) || escapedAsText) {
      continue;
    }

    tags.push(tag);

    const close = closingAt.get(tag.start);

    if (close !== undefined) {
      codeBodies.push({ start: tag.end, end: close });
      ignoredUntil = close;
    }
  }

  const isCodeBody = offsetIn(codeBodies);

  const isTagBody = offsetIn(
    tags.map(({ start, end }) => ({ start: start + 1, end }))
  );

  const { anchorMarkers, expressions } = findBraces(
    source,
    (offset) => isLiteral(offset) || isCodeBody(offset) || isTagBody(offset)
  );

  return {
    anchorMarkers,
    expressions,
    tags,
    isProse: (offset: number) => !isHtml(offset) && isProse(offset),
  };
};

export type MdfxTag = Tag;

export const pascalCase = (name: string): boolean =>
  /^[A-Z][A-Za-z0-9]*$/u.test(name);

export const barePlaceholder = (tag: Tag): boolean =>
  pascalCase(tag.name) && tag.spelling === `<${tag.name}>`;

interface Attributes {
  readonly attributes: Readonly<Record<string, string>>;
  readonly selfClosing: boolean;
}

export const readAttributes = (tag: Tag): Attributes | undefined => {
  const suffix = tag.spelling.slice(tag.name.length + (tag.closing ? 2 : 1));

  if (tag.closing) {
    return /^[\t ]*>$/u.test(suffix)
      ? { attributes: {}, selfClosing: false }
      : undefined;
  }

  const parts =
    /^(?:[\t ]+[A-Za-z_][a-zA-Z0-9_-]*[\t ]*=[\t ]*(?:"[^"\r\n]*"|'[^'\r\n]*'))*[\t ]*(?<slash>\/?)>$/u.exec(
      suffix
    );

  if (!parts) {
    return undefined;
  }

  const attributes = new Map<string, string>();
  let duplicate = false;

  const parser = new Parser(
    {
      onattribute(name, value) {
        duplicate ||= name === "__proto__" || attributes.has(name);
        attributes.set(name, value);
      },
    },
    { lowerCaseAttributeNames: false }
  );

  parser.end(`<mdfx-tag${suffix}`);

  return duplicate
    ? undefined
    : {
        attributes: Object.fromEntries(attributes),
        selfClosing: parts.groups?.slash === "/",
      };
};

export const markerEdit = ({ start, end, indent }: Tag): Edit => ({
  end,
  start,
  text: `\n${indent}${marker}`,
});
