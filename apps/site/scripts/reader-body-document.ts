import { Effect, Predicate, Schema } from "effect";
import { DomUtils, ElementType, parseDocument } from "htmlparser2";

import {
  ReaderAttributeName,
  ReaderBreadcrumb,
  ReaderNode,
  ReaderTag,
} from "../../web/src/client/reader-node.js";
import type { ReaderNodeValue } from "../../web/src/client/reader-node.js";
import { ReaderInputError } from "./reader-input-error.ts";

const allowedTagSet = new Set<string>(ReaderTag.literals);

const allowedAttributeSet = new Set<string>(ReaderAttributeName.literals);

const isReaderTag = (value: string): value is typeof ReaderTag.Type =>
  allowedTagSet.has(value);

const isReaderAttributeName = (
  value: string
): value is typeof ReaderAttributeName.Type => allowedAttributeSet.has(value);

const ReaderBodyHeader = Schema.Struct({
  breadcrumb: Schema.optional(ReaderBreadcrumb),
  heading: Schema.String,
});

const extractNewsTitle = (html: string, marker: number) => {
  const asideStart = html.lastIndexOf("<aside", marker);
  const asideEnd = html.indexOf("</aside>", marker);

  const snippet =
    asideStart !== -1 && asideEnd !== -1
      ? html.slice(asideStart, asideEnd + 8)
      : html;

  const callout = DomUtils.getElementsByTagName(
    "aside",
    parseDocument(snippet).children
  ).find(
    (element) =>
      element.attribs.class?.split(/\s+/u).includes("news-callout") === true
  );

  const link =
    callout === undefined
      ? undefined
      : DomUtils.getElementsByTagName("a", callout.children).at(0);

  return link === undefined ? undefined : DomUtils.textContent(link);
};

export const readerNewsTitle = (html: string) => {
  const marker = html.indexOf("news-callout");

  return marker === -1 ? undefined : extractNewsTitle(html, marker);
};

export interface ReaderCopyPromptText {
  readonly id: string;
  readonly text: string;
}

type Element = Parameters<typeof DomUtils.getAttributeValue>[0];

const hasClass = (element: Element, name: string) =>
  (element.attribs.class ?? "").split(/\s+/u).includes(name);

export const compileReaderNodes = (
  nodes: ReturnType<typeof parseDocument>["children"],
  sourcePath: string,
  copyPrompts: readonly ReaderCopyPromptText[] = []
) => {
  const failures: string[] = [];

  const copyPrompt = (element: Element): ReaderNodeValue => {
    const button = DomUtils.findOne(
      (candidate) => candidate.name === "button",
      element.children
    );

    const prompt = copyPrompts.find(
      (entry) => entry.text === button?.attribs["data-text"]
    );

    if (button === null || prompt === undefined) {
      failures.push(
        "Copy control text matches no known copy prompt; add the prompt to copyPrompts in apps/site/scripts/component-data.ts"
      );

      return ReaderNode.Text({ value: "" });
    }

    return ReaderNode.CopyPrompt({
      id: prompt.id,
      primary: hasClass(button, "copy-primary"),
    });
  };

  const convert = (node: (typeof nodes)[number]): ReaderNodeValue => {
    if (node.type === ElementType.Text) {
      return ReaderNode.Text({ value: node.data });
    }

    if (node.type === ElementType.Comment) {
      return ReaderNode.Text({ value: "" });
    }

    if (node.type !== ElementType.Tag) {
      failures.push(
        `Unsupported node ${node.type}; add an explicit reader projection`
      );

      return ReaderNode.Text({ value: "" });
    }

    if (node.name === "span" && hasClass(node, "copy-actions")) {
      return copyPrompt(node);
    }

    const children = node.children.map(convert);

    const attributes = Object.entries(node.attribs)
      .map(([name, value]) => {
        if (!isReaderAttributeName(name)) {
          failures.push(
            `Unsupported attribute ${name} on <${node.name}>; add an explicit reader projection`
          );

          return null;
        }

        if (name === "href" || name === "src" || name === "srcset") {
          const urls =
            name === "srcset"
              ? value
                  .split(",")
                  .map((candidate) => candidate.trim().split(/\s+/u)[0] ?? "")
              : [value];

          for (const url of urls) {
            if (
              /^[a-z][a-z\d+.-]*:/iu.test(url) &&
              !/^(?:https?:\/\/|mailto:)/u.test(url)
            ) {
              failures.push(
                `Unsupported ${name} URL ${url}; use a public HTTP, relative, fragment or mailto link`
              );
            }
          }
        }

        return { name, value };
      })
      .filter(Predicate.isNotNull);

    if (!isReaderTag(node.name)) {
      failures.push(
        `Unsupported element <${node.name}>; add an explicit reader projection`
      );

      return ReaderNode.Text({ value: "" });
    }

    return ReaderNode.Element({ attributes, children, tag: node.name });
  };

  const converted = nodes.map(convert);

  if (failures.length > 0) {
    throw new ReaderInputError({ message: failures.join("\n"), sourcePath });
  }

  return converted;
};

export const compileReaderSnippet = (html: string, sourcePath: string) =>
  compileReaderNodes(parseDocument(html).children, sourcePath);

const mainSlice = (html: string) => {
  const firstOpen = html.indexOf("<main");

  if (firstOpen === -1 || html.includes("<main", firstOpen + 5)) {
    return html;
  }

  const close = html.indexOf("</main>", firstOpen);

  return close === -1 ? html : html.slice(firstOpen, close + 7);
};

const readBody = (
  html: string,
  sourcePath: string,
  copyPrompts: readonly ReaderCopyPromptText[]
) => {
  const document = parseDocument(mainSlice(html));
  const mains = DomUtils.getElementsByTagName("main", document.children);
  const main = mains.at(0);

  if (main === undefined || mains.length !== 1) {
    throw new Error("Reader document requires exactly one main element");
  }

  const headingIndex = main.children.findIndex(
    (node) => node.type === ElementType.Tag && node.name === "h1"
  );

  const heading = main.children.at(headingIndex);

  if (
    headingIndex === -1 ||
    heading === undefined ||
    heading.type !== ElementType.Tag
  ) {
    throw new Error("Reader document requires a direct h1 child in main");
  }

  const prefixFailures = main.children.slice(0, headingIndex).filter((node) => {
    if (node.type === ElementType.Comment) {
      return false;
    }

    if (node.type === ElementType.Text) {
      return node.data.trim() !== "";
    }

    if (node.type !== ElementType.Tag) {
      return true;
    }

    const classes = (node.attribs.class ?? "").split(/\s+/u);

    return !(
      (node.name === "p" && classes.includes("agent-pointer")) ||
      (node.name === "aside" && classes.includes("news-callout")) ||
      (node.name === "nav" && node.attribs["aria-label"] === "Breadcrumb")
    );
  });

  if (prefixFailures.length > 0) {
    throw new ReaderInputError({
      message:
        "Human content precedes the heading; put the document h1 before its body to preserve every node",
      sourcePath,
    });
  }

  const breadcrumbs = DomUtils.getElementsByTagName(
    "nav",
    main.children
  ).filter((node) => node.attribs["aria-label"] === "Breadcrumb");

  const breadcrumb = breadcrumbs.at(0);

  const link =
    breadcrumb === undefined
      ? undefined
      : DomUtils.getElementsByTagName("a", breadcrumb.children).at(0);

  const header = Schema.decodeUnknownSync(ReaderBodyHeader)({
    breadcrumb:
      breadcrumb === undefined || link === undefined
        ? undefined
        : {
            href: link.attribs.href,
            label: DomUtils.textContent(link),
          },
    heading: DomUtils.textContent(heading),
  });

  return {
    ...header,
    nodes: compileReaderNodes(
      main.children.slice(headingIndex),
      sourcePath,
      copyPrompts
    ),
  };
};

export const compileReaderBody = Effect.fn("compileReaderBody")(
  function* compileReaderBody(
    html: string,
    sourcePath: string,
    copyPrompts: readonly ReaderCopyPromptText[] = []
  ) {
    return yield* Effect.try({
      catch: (cause) =>
        new ReaderInputError({
          cause,
          message: Schema.is(ReaderInputError)(cause)
            ? cause.message
            : "Cannot project the reader body; repair the generated document structure",
          sourcePath,
        }),
      try: () => readBody(html, sourcePath, copyPrompts),
    });
  }
);

export const compileReaderBodies = Effect.fn("compileReaderBodies")(
  function* compileReaderBodies(
    pages: readonly { readonly html: string; readonly sourcePath: string }[]
  ) {
    return yield* Effect.validate(pages, (page) =>
      compileReaderBody(page.html, page.sourcePath)
    );
  }
);
