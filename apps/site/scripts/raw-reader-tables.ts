import { ElementType, parseDocument } from "htmlparser2";

const blockTags = new Set([
  "article",
  "br",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "main",
  "p",
  "section",
  "ul",
  "ol",
]);

const lineNumberAt = (html: string, offset: number) => {
  let count = 1;

  for (let index = 0; index < offset; index += 1) {
    if (html.codePointAt(index) === 10) {
      count += 1;
    }
  }

  return count;
};

const stripRawTextPreservingLines = (html: string) =>
  html.replaceAll(
    /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/giu,
    (match) => match.replaceAll(/[^\n]+/gu, "")
  );

export const rawReaderTables = (html: string) => {
  if (!html.includes("|")) {
    return [];
  }

  const sanitized = stripRawTextPreservingLines(html);

  if (!/\|[^\n]*\|/u.test(sanitized)) {
    return [];
  }

  const document = parseDocument(sanitized, { withStartIndices: true });
  const findings: { line: number; text: string }[] = [];
  let text = "";
  let lineOffset = 0;
  let lineDelta = 0;

  const flush = () => {
    const trimmed = text.trim();

    if (
      trimmed.includes("|") &&
      (/^\|.*\|$/u.test(trimmed) || /\|\s*:?-{3,}:?\s*\|/u.test(trimmed))
    ) {
      findings.push({
        line: lineNumberAt(sanitized, lineOffset) + lineDelta,
        text: trimmed,
      });
    }

    text = "";
  };

  const visit = (node: (typeof document.children)[number]) => {
    if (
      node.type === ElementType.Tag ||
      node.type === ElementType.Script ||
      node.type === ElementType.Style
    ) {
      if (["pre", "code", "script", "style"].includes(node.name)) {
        return;
      }

      const block = blockTags.has(node.name);

      if (block) {
        flush();
      }

      for (const child of node.children) {
        visit(child);
      }

      if (block) {
        flush();
      }
    } else if (node.type === ElementType.Text) {
      for (const [index, part] of node.data.split("\n").entries()) {
        if (index > 0) {
          flush();
        }

        if (text.length === 0) {
          lineOffset = node.startIndex ?? 0;
          lineDelta = index;
        }

        text += part;
      }
    }
  };

  for (const node of document.children) {
    visit(node);
  }

  flush();

  return findings;
};
