import { Parser } from "htmlparser2";
import type { Root } from "mdast";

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

    const lineStart =
      Math.max(
        source.lastIndexOf("\n", start - 1),
        source.lastIndexOf("\r", start - 1)
      ) + 1;

    const indent = source.slice(lineStart, start);

    const ownLine =
      /^ {0,3}$/u.test(indent) &&
      /^[\t ]*(?:[\r\n]|$)/u.test(source.slice(end));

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

const markdownRanges = (
  tree: Root,
  { source, originalOffset }: ReturnType<typeof rewrite>
) => {
  const literal: Range[] = [];
  const html: Range[] = [];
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
    } else if (node.type === "html") {
      html.push({ start: originalOffset(start), end: originalOffset(end) });
    } else if (node.type === "link" || node.type === "image") {
      const labelEnd =
        node.type === "link"
          ? node.children.at(-1)?.position?.end.offset
          : undefined;

      const tailStart = source.indexOf("](", labelEnd ?? start);

      if (tailStart !== -1 && tailStart < end) {
        literal.push({
          start: originalOffset(tailStart + 2),
          end: originalOffset(end),
        });
      }
    }
  });

  return { literal, html };
};

const containsOffset = (ranges: readonly Range[], offset: number): boolean =>
  ranges.some(({ start, end }) => start <= offset && offset < end);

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

      return tag.ownLine ? [markerEdit(tag)] : [];
    })
  );

  const { literal, html } = markdownRanges(
    parseMarkdown(marked.source),
    marked
  );

  const isLiteral = (offset: number) => containsOffset(literal, offset);

  const codeBodies: Range[] = [];
  const tags: Tag[] = [];
  let ignoredUntil = 0;

  for (const [index, tag] of candidates.entries()) {
    const escapedAsText =
      tag.escaped && !(tag.forbidden && containsOffset(html, tag.start));

    if (tag.start < ignoredUntil || isLiteral(tag.start) || escapedAsText) {
      continue;
    }

    tags.push(tag);

    if (!tag.closing && /^(?:script|style)$/iu.test(tag.name)) {
      const close = candidates.find(
        (other, i) =>
          i > index &&
          other.closing &&
          other.name.toLowerCase() === tag.name.toLowerCase()
      );

      if (close) {
        codeBodies.push({ start: tag.end, end: close.start });
        ignoredUntil = close.start;
      }
    }
  }

  const expressions: Range[] = [];
  const braces: number[] = [];

  for (const match of source.matchAll(/[{}]/gu)) {
    const { index } = match;

    if (
      escaped(source, index) ||
      isLiteral(index) ||
      containsOffset(codeBodies, index) ||
      tags.some(({ start, end }) => start < index && index < end)
    ) {
      continue;
    }

    if (match[0] === "{") {
      braces.push(index);
    } else {
      const start = braces.pop();

      if (start !== undefined && braces.length === 0) {
        expressions.push({ start, end: index + 1 });
      }
    }
  }

  for (const start of braces) {
    if (/^[#:/@]/u.test(source.slice(start + 1))) {
      expressions.push({ start, end: start + 2 });
    }
  }

  return { expressions, tags };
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
