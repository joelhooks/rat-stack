import { Predicate, Schema, SchemaIssue } from "effect";
import { Parser } from "htmlparser2";
import type {
  Node,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
  Text,
} from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import type { Options as StringifyOptions } from "remark-stringify";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";

import { buildError, violation } from "./content-error.ts";
import { sentenceContext } from "./wiki-backlinks.ts";

export interface SvxYaml extends Node {
  type: "yaml";
  value: string;
}

declare module "mdast" {
  interface RootContentMap {
    yaml: SvxYaml;
  }
}

const frontmatterSchema = Schema.JsonObject;

const stringifyOptions = {
  bullet: "-",
  fences: true,
  handlers: {
    yaml: (node: Nodes) => {
      if (node.type !== "yaml") {
        throw buildError(
          "frontmatter stringify",
          "<inline>",
          violation(
            "Expected a yaml node.",
            "The frontmatter parser found a leading fence without YAML inside it.",
            "write the frontmatter as YAML between two `---` lines at the top of the file."
          )
        );
      }

      return `---\n${node.value}\n---`;
    },
  },
  listItemIndent: "one",
} as const;

const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, stringifyOptions)
  .freeze();

const textWithEncodedMarkup: NonNullable<
  NonNullable<StringifyOptions["handlers"]>["text"]
> = (node: Text, _parent, state, info) =>
  state.safe(node.value, { ...info, encode: ["&", "<"] });

const characterReference = (character: string) =>
  `&#x${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()};`;

const htmlCodeWithPipes = (
  children: readonly PhrasingContent[]
): PhrasingContent[] =>
  children.map((child) => {
    if (child.type === "inlineCode" && child.value.includes("|")) {
      return {
        type: "html",
        value: `<code>${child.value.replaceAll(/[\\&:<>@[\]`{|}*_~]/gu, characterReference)}</code>`,
      };
    }

    return "children" in child
      ? { ...child, children: htmlCodeWithPipes(child.children) }
      : child;
  });

const sourceMarkdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, {
    ...stringifyOptions,
    handlers: {
      ...stringifyOptions.handlers,
      text: textWithEncodedMarkup,
    },
    unsafe: [{ character: "&", inConstruct: "phrasing" }],
  })
  .freeze();

export const scanLeadingFrontmatterFence = (
  source: string,
  sourcePath: string
) => {
  const lines = source.split("\n");

  if (lines[0]?.replace(/^\uFEFF/u, "").trimEnd() !== "---") {
    return { body: source, offset: 0, prefixLines: 0, yaml: undefined };
  }

  const closing = lines.findIndex(
    (line, index) => index > 0 && line.trimEnd() === "---"
  );

  if (closing === -1) {
    throw buildError(
      "frontmatter fence",
      sourcePath,
      violation(
        "Leading frontmatter must have a closing --- fence.",
        "Without it, the whole page parses as frontmatter.",
        "add a `---` line after the last frontmatter field."
      )
    );
  }

  const prefix = lines.slice(0, closing + 1).join("\n");
  const offset = prefix.length + (closing < lines.length - 1 ? 1 : 0);

  const yaml: SvxYaml = {
    type: "yaml",
    value: lines
      .slice(1, closing)
      .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
      .join("\n"),
  };

  return { body: source.slice(offset), offset, prefixLines: closing + 1, yaml };
};

export const visitContentNodes = (
  node: Nodes,
  visit: (node: Nodes) => void
): void => {
  const pending: Nodes[] = [node];

  while (pending.length > 0) {
    const next = pending.pop();

    if (next === undefined) {
      break;
    }

    visit(next);

    if ("children" in next) {
      for (let index = next.children.length - 1; index >= 0; index -= 1) {
        const child = next.children[index];

        if (child !== undefined) {
          pending.push(child);
        }
      }
    }
  }
};

const parsedMarkdownCache = new Map<string, Root>();

const parsedMarkdownCacheLimit = 2000;

export const parseContentMarkdownReadonly = (
  source: string,
  sourcePath = "<inline>"
): Root => {
  const cached = parsedMarkdownCache.get(source);

  if (cached !== undefined) {
    return cached;
  }

  const leading = scanLeadingFrontmatterFence(source, sourcePath);
  const root = markdownProcessor.parse(leading.body);

  if (leading.prefixLines !== 0 || leading.offset !== 0) {
    visitContentNodes(root, (node) => {
      if (node.position !== undefined) {
        node.position.start.line += leading.prefixLines;
        node.position.end.line += leading.prefixLines;

        if (node.position.start.offset !== undefined) {
          node.position.start.offset += leading.offset;
        }

        if (node.position.end.offset !== undefined) {
          node.position.end.offset += leading.offset;
        }
      }
    });
  }

  if (leading.yaml !== undefined) {
    root.children.unshift(leading.yaml);
  }

  if (parsedMarkdownCache.size >= parsedMarkdownCacheLimit) {
    parsedMarkdownCache.clear();
  }

  parsedMarkdownCache.set(source, root);

  return root;
};

export const parseContentMarkdown = (
  source: string,
  sourcePath = "<inline>"
): Root => structuredClone(parseContentMarkdownReadonly(source, sourcePath));

export const stringifyContentMarkdown = (root: Root) =>
  markdownProcessor.stringify(root);

export const stringifySourceMarkdown = (root: Root) => {
  visitContentNodes(root, (node) => {
    if (node.type === "tableCell") {
      node.children = htmlCodeWithPipes(node.children);
    }
  });

  return sourceMarkdownProcessor.stringify(root);
};

export const frontmatterSchemaError = (
  source: string,
  sourcePath: string,
  error: Schema.SchemaError,
  field?: string,
  repair = `correct or remove the named key in \`${sourcePath}\`.`
) => {
  const {
    issues: [issue],
  } = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue);

  const schemaPath = [
    ...(field === undefined ? [] : [field]),
    ...(issue?.path ?? []).map((part) =>
      String(Predicate.isObject(part) ? part.key : part)
    ),
  ];

  const [key] = schemaPath;

  const lines = source
    .slice(0, scanLeadingFrontmatterFence(source, sourcePath).offset)
    .split("\n");

  const index =
    key === undefined
      ? -1
      : lines.findIndex(
          (line) =>
            line.startsWith(`${key}:`) ||
            line.startsWith(`${JSON.stringify(key)}:`) ||
            line.startsWith(`'${key}':`)
        );

  const location = `${sourcePath}:${index < 0 ? 1 : index + 1}`;

  return buildError(
    "frontmatter",
    location,
    violation(
      `Invalid frontmatter at \`${schemaPath.join(".") || "<root>"}\`.`,
      "The page metadata does not match its schema.",
      repair,
      error
    )
  );
};

export const frontmatterData = (
  source: string,
  sourcePath: string
): typeof frontmatterSchema.Type => {
  const leading = scanLeadingFrontmatterFence(source, sourcePath);

  if (leading.yaml === undefined || leading.yaml.value.trim() === "") {
    return {};
  }

  try {
    return Schema.decodeUnknownSync(frontmatterSchema)(
      parseYaml(leading.yaml.value)
    );
  } catch (error) {
    throw Schema.isSchemaError(error)
      ? frontmatterSchemaError(source, sourcePath, error)
      : buildError("frontmatter YAML", `${sourcePath}:1`, error);
  }
};

export interface HtmlToken {
  readonly attributes: Readonly<Record<string, string>>;
  readonly end: number;
  readonly kind: "open" | "close";
  readonly name: string;
  readonly selfClosing: boolean;
  readonly quotedAttributes: readonly string[];
  readonly start: number;
}

const readHtmlText = (
  html: string,
  record?: (rawOffset: number, textOffset: number) => void
): string => {
  const text: string[] = [];
  let length = 0;
  let pendingBoundaryCloses = 0;
  const boundaries = new Set(["br", "div", "li", "ol", "p", "pre", "ul"]);

  const append = (value: string) => {
    text.push(value);
    length += value.length;
  };

  const parser = new Parser(
    {
      onclosetag(name) {
        if (boundaries.has(name)) {
          pendingBoundaryCloses -= 1;
          append("\n");
        }
      },
      onopentag(name) {
        record?.(parser.startIndex, length + pendingBoundaryCloses);

        if (boundaries.has(name)) {
          pendingBoundaryCloses += 1;
          append("\n");
        }
      },
      ontext: append,
    },
    { decodeEntities: true, xmlMode: true }
  );

  parser.end(html);

  return text.join("");
};

export const htmlPlainText = (html: string): string => readHtmlText(html);

export const htmlLineAt = (source: string, firstLine: number) => {
  let line = firstLine;
  let newline = source.indexOf("\n");

  return (offset: number) => {
    while (newline >= 0 && newline < offset) {
      line += 1;
      newline = source.indexOf("\n", newline + 1);
    }

    return line;
  };
};

const htmlTextIndex = (html: string) => {
  const positions = new Map<number, number>();

  const text = readHtmlText(html, (raw, decoded) => {
    positions.set(raw, decoded);
  });

  return { text, positions };
};

export const htmlTokens = (html: string): readonly HtmlToken[] => {
  const tokens: HtmlToken[] = [];
  let selfClosingName = "";
  let quotedAttributes: string[] = [];

  const parser = new Parser(
    {
      onattribute(name, _value, quote) {
        if (quote === '"' || quote === "'") {
          quotedAttributes.push(name);
        }
      },
      onclosetag(name, implied) {
        if (selfClosingName === name) {
          selfClosingName = "";

          return;
        }

        if (!implied) {
          tokens.push({
            attributes: {},
            end: parser.endIndex + 1,
            kind: "close",
            name,
            quotedAttributes: [],
            selfClosing: false,
            start: parser.startIndex,
          });
        }
      },
      onopentag(name, attributes) {
        const start = parser.startIndex;
        const end = parser.endIndex + 1;
        const selfClosing = html.slice(start, end).endsWith("/>");
        selfClosingName = selfClosing ? name : "";
        tokens.push({
          attributes,
          end,
          kind: "open",
          name,
          quotedAttributes: [...quotedAttributes],
          selfClosing,
          start,
        });
      },
      onopentagname() {
        quotedAttributes = [];
      },
    },
    {
      decodeEntities: true,
      lowerCaseAttributeNames: false,
      lowerCaseTags: false,
      xmlMode: true,
    }
  );

  parser.write(html);
  parser.end();

  return tokens;
};

export const countHtmlElements = (html: string, name: string) => {
  const target = name.toLowerCase();

  if (!html.toLowerCase().includes(`<${target}`)) {
    return 0;
  }

  return htmlTokens(html).filter(
    (token) => token.kind === "open" && token.name.toLowerCase() === target
  ).length;
};

export const contentCodeSpans = (source: string): readonly string[] => {
  const spans: string[] = [];
  visitContentNodes(parseContentMarkdownReadonly(source), (node) => {
    if (node.type === "inlineCode") {
      spans.push(node.value);
    }
  });

  return spans;
};

export interface ContentLink {
  readonly href: string;
  readonly line: number;
  readonly context: string;
}

const textOf = (node: Nodes): string => {
  if (node.type === "html") {
    return htmlPlainText(node.value);
  }

  if (node.type === "break") {
    return " ";
  }

  if (node.type === "text" || node.type === "inlineCode") {
    return node.value;
  }

  return "children" in node ? node.children.map(textOf).join("") : "";
};

const textOffset = (parent: Nodes, needle: Nodes): number | undefined => {
  if (parent === needle) {
    return 0;
  }

  if ("children" in parent) {
    let offset = 0;

    for (const child of parent.children) {
      const found = textOffset(child, needle);

      if (found !== undefined) {
        return offset + found;
      }

      offset += textOf(child).length;
    }
  }

  return undefined;
};

const htmlContentLinks = (
  value: string,
  line: number,
  fields: readonly string[],
  withLocations: boolean,
  contextAt: (rawOffset: number, tokenLine: number) => string
): readonly ContentLink[] => {
  const lineAt = withLocations ? htmlLineAt(value, line) : undefined;

  return htmlTokens(value).flatMap((token) =>
    fields.flatMap((field) => {
      const href = token.attributes[field];

      if (
        href === undefined ||
        (!token.quotedAttributes.includes(field) &&
          href.startsWith("{") &&
          href.endsWith("}"))
      ) {
        return [];
      }

      const tokenLine = lineAt?.(token.start) ?? line;

      return [
        { href, line: tokenLine, context: contextAt(token.start, tokenLine) },
      ];
    })
  );
};

const scanLinks = (
  root: Root,
  includeImages: boolean,
  withContext: boolean,
  withLocations: boolean,
  sourcePath: string
): readonly ContentLink[] => {
  const definitions = new Map<string, string>();
  const links: ContentLink[] = [];
  visitContentNodes(root, (node) => {
    if (node.type === "definition") {
      definitions.set(node.identifier, node.url);
    }
  });

  const visit = (node: Nodes, parentBlock?: Nodes): void => {
    const block =
      node.type === "paragraph" ||
      node.type === "heading" ||
      node.type === "tableCell"
        ? node
        : parentBlock;

    const line = node.position?.start.line ?? 1;

    const context = () =>
      block === undefined || !withContext
        ? ""
        : sentenceContext(textOf(block), textOffset(block, node) ?? 0);

    const add = (href: string) =>
      links.push({ href, line, context: context() });

    if (node.type === "link" || (includeImages && node.type === "image")) {
      add(node.url);
    } else if (
      node.type === "linkReference" ||
      (includeImages && node.type === "imageReference")
    ) {
      const href = definitions.get(node.identifier);

      if (href !== undefined) {
        add(href);
      }
    } else if (node.type === "html") {
      let indexed: ReturnType<typeof htmlTextIndex> | undefined;
      let insideBlock: string | undefined;

      links.push(
        ...htmlContentLinks(
          node.value,
          line,
          includeImages ? ["href", "src"] : ["href"],
          withLocations,
          (rawOffset, tokenLine) => {
            if (!withContext || block !== undefined) {
              return (insideBlock ??= context());
            }

            indexed ??= htmlTextIndex(node.value);
            const position = indexed.positions.get(rawOffset);

            if (position === undefined) {
              throw buildError(
                "index HTML backlink context",
                sourcePath,
                violation(
                  `Missing HTML backlink text offset ${rawOffset} at line ${tokenLine}.`,
                  "An offset mismatch could attach the wrong sentence to a backlink.",
                  "Check the token and decoded offsets in `htmlTextIndex`."
                )
              );
            }

            return sentenceContext(indexed.text, position);
          }
        )
      );
    }

    if ("children" in node) {
      for (const child of node.children) {
        visit(child, block);
      }
    }
  };

  visit(root);

  return links;
};

export const contentLinks = (
  root: Root,
  includeImages = true,
  withContext = false,
  sourcePath = "<markdown>"
): readonly ContentLink[] =>
  scanLinks(root, includeImages, withContext, true, sourcePath);

export const contentLinkHrefs = (
  source: string,
  includeImages = true
): readonly string[] => [
  ...new Set(
    scanLinks(
      parseContentMarkdownReadonly(source),
      includeImages,
      false,
      false,
      "<markdown>"
    ).map(({ href }) => href)
  ),
];

export const contentRoot = (children: readonly RootContent[]): Root => ({
  children: [...children],
  type: "root",
});

interface TextReplacement {
  readonly end: number;
  readonly start: number;
  readonly value: string;
}

const replaceTextSpans = (
  source: string,
  replacements: readonly TextReplacement[]
) => {
  let result = source;

  for (const replacement of replacements.toSorted(
    (left, right) => right.start - left.start
  )) {
    result =
      result.slice(0, replacement.start) +
      replacement.value +
      result.slice(replacement.end);
  }

  return result;
};

const htmlCommentSpans = (html: string): readonly TextReplacement[] => {
  const replacements: TextReplacement[] = [];

  const parser = new Parser(
    {
      oncomment() {
        replacements.push({
          end: parser.endIndex + 1,
          start: parser.startIndex,
          value: "",
        });
      },
    },
    { xmlMode: true }
  );

  parser.end(html);

  return replacements;
};

export const stripHtmlComments = (html: string) =>
  replaceTextSpans(html, htmlCommentSpans(html));

export const stripContentComments = (source: string): string => {
  if (!source.includes("<!--")) {
    return source;
  }

  const replacements: TextReplacement[] = [];
  visitContentNodes(parseContentMarkdownReadonly(source), (node) => {
    if (
      node.type === "html" &&
      node.position?.start.offset !== undefined &&
      node.position.end.offset !== undefined
    ) {
      const { offset } = node.position.start;

      for (const span of htmlCommentSpans(
        source.slice(offset, node.position.end.offset)
      )) {
        replacements.push({
          ...span,
          end: offset + span.end,
          start: offset + span.start,
        });
      }
    }
  });

  return replaceTextSpans(source, replacements);
};

export const normalizeHtmlAttributeNewlines = (
  html: string,
  attribute: string
): string => {
  const replacements: TextReplacement[] = [];

  const parser = new Parser(
    {
      onattribute(name, _value, quote) {
        if (name === attribute && (quote === '"' || quote === "'")) {
          const start = html.indexOf(quote, parser.startIndex) + 1;
          const end = html.indexOf(quote, start);
          replacements.push({
            end,
            start,
            value: html.slice(start, end).replaceAll("\n", "&#10;"),
          });
        }
      },
    },
    { xmlMode: true }
  );

  parser.end(html);

  return replaceTextSpans(html, replacements);
};
