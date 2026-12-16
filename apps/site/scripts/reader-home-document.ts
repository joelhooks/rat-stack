import { linkGlossaryMarkdown } from "@rat-stack/lore/wiki-compiler";
import { Data, Predicate } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";
import type { PhrasingContent, RootContent } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { linkLoreTerms } from "./content-lib.ts";
import type { LoreHastNode, LoreTermTarget } from "./content-lib.ts";
import { linkStackEntities } from "./content-links.ts";

type ParsedInline = Data.TaggedEnum<{
  Code: { readonly value: string };
  Emphasis: { readonly content: readonly ParsedInline[] };
  Link: { readonly href: string; readonly value: string };
  Strong: { readonly content: readonly ParsedInline[] };
  Text: { readonly value: string };
}>;

const Inline = Data.taggedEnum<ParsedInline>();

type HomeBlock = Data.TaggedEnum<{
  CodeFence: {
    readonly language: string;
    readonly meta: string;
    readonly value: string;
  };
  CopyPrompt: { readonly id: string };
  Diagram: { readonly alt: string; readonly value: string };
  Figure: {
    readonly alt: string;
    readonly className?: string;
    readonly darkSrc?: string;
    readonly height: number;
    readonly src: string;
    readonly width: number;
  };
  Heading: {
    readonly id: string;
    readonly level: number;
    readonly title: string;
  };
  List: { readonly items: readonly (readonly ParsedInline[])[] };
  Paragraph: { readonly content: readonly ParsedInline[] };
}>;

const Block = Data.taggedEnum<HomeBlock>();

const plainInline = (node: PhrasingContent): string => {
  if (node.type === "text" || node.type === "inlineCode") {
    return node.value;
  }

  if (
    node.type === "emphasis" ||
    node.type === "strong" ||
    node.type === "link"
  ) {
    return node.children.map(plainInline).join("");
  }

  throw new Error(
    `Unsupported home inline ${node.type} at line ${node.position?.start.line}; add a reader renderer before building`
  );
};

const inlineDocument = (node: PhrasingContent): ParsedInline => {
  if (node.type === "text") {
    return Inline.Text({ value: node.value });
  }

  if (node.type === "inlineCode") {
    return Inline.Code({ value: node.value });
  }

  if (node.type === "link") {
    return Inline.Link({
      href: node.url,
      value: node.children.map(plainInline).join(""),
    });
  }

  if (node.type === "emphasis") {
    return Inline.Emphasis({ content: node.children.map(inlineDocument) });
  }

  if (node.type === "strong") {
    return Inline.Strong({ content: node.children.map(inlineDocument) });
  }

  throw new Error(
    `Unsupported home inline ${node.type} at line ${node.position?.start.line}; add a reader renderer before building`
  );
};

const blockDocument = (node: RootContent): HomeBlock => {
  if (node.type === "paragraph") {
    return Block.Paragraph({ content: node.children.map(inlineDocument) });
  }

  if (node.type === "heading") {
    const title = node.children.map(plainInline).join("");

    return Block.Heading({
      id: title
        .toLowerCase()
        .replaceAll(/[^\w -]/gu, "")
        .replaceAll(/\s+/gu, "-"),
      level: node.depth,
      title,
    });
  }

  if (node.type === "code") {
    return Block.CodeFence({
      language: node.lang ?? "",
      meta: node.meta ?? "",
      value: node.value,
    });
  }

  if (node.type === "list") {
    return Block.List({
      items: node.children.map((item) => {
        const paragraph = item.children.at(0);

        if (item.children.length !== 1 || paragraph?.type !== "paragraph") {
          throw new Error(
            `Unsupported home list item at line ${item.position?.start.line}; preserve nested blocks in the reader Document`
          );
        }

        return paragraph.children.map(inlineDocument);
      }),
    });
  }

  throw new Error(
    `Unsupported home block ${node.type} at line ${node.position?.start.line}; add a reader renderer before building`
  );
};

const inlineToTermTree = (node: ParsedInline): LoreHastNode =>
  Inline.$match(node, {
    Code: ({ value }) => ({
      children: [{ type: "text", value }],
      tagName: "code",
      type: "element",
    }),
    Emphasis: ({ content }) => ({
      children: content.map(inlineToTermTree),
      tagName: "em",
      type: "element",
    }),
    Link: ({ href, value }) => ({
      children: [{ type: "text", value }],
      properties: { href },
      tagName: "a",
      type: "element",
    }),
    Strong: ({ content }) => ({
      children: content.map(inlineToTermTree),
      tagName: "strong",
      type: "element",
    }),
    Text: ({ value }) => ({ type: "text", value }),
  });

const termTreeText = (node: LoreHastNode): string =>
  node.value ?? (node.children ?? []).map(termTreeText).join("");

const inlineFromTermTree = (node: LoreHastNode): ParsedInline => {
  if (node.type === "text" && node.value !== undefined) {
    return Inline.Text({ value: node.value });
  }

  const children = node.children ?? [];

  if (node.tagName === "a" && node.properties?.href !== undefined) {
    return Inline.Link({
      href: node.properties.href,
      value: children.map(termTreeText).join(""),
    });
  }

  if (node.tagName === "code") {
    return Inline.Code({ value: children.map(termTreeText).join("") });
  }

  if (node.tagName === "em") {
    return Inline.Emphasis({ content: children.map(inlineFromTermTree) });
  }

  if (node.tagName === "strong") {
    return Inline.Strong({ content: children.map(inlineFromTermTree) });
  }

  throw new Error(
    `Unsupported home term node ${node.tagName ?? node.type}; keep the term tree inside the inline contract`
  );
};

const weaveHomeTerms = (
  blocks: readonly HomeBlock[],
  targets: readonly LoreTermTarget[],
  route: string
) => {
  const children = blocks.map((block): LoreHastNode => {
    if (Predicate.isTagged(block, "Paragraph")) {
      return {
        children: block.content.map(inlineToTermTree),
        tagName: "p",
        type: "element",
      };
    }

    if (Predicate.isTagged(block, "List")) {
      return {
        children: block.items.map((item) => ({
          children: item.map(inlineToTermTree),
          tagName: "li",
          type: "element",
        })),
        tagName: "ul",
        type: "element",
      };
    }

    return { tagName: "pre", type: "element" };
  });

  const termTree = { children, type: "root" };
  linkStackEntities()(termTree);
  linkLoreTerms(targets, route, new Set<string>())()(termTree);

  return blocks.map((block, index) => {
    const woven = children[index]?.children ?? [];

    if (Predicate.isTagged(block, "Paragraph")) {
      return Block.Paragraph({ content: woven.map(inlineFromTermTree) });
    }

    if (Predicate.isTagged(block, "List")) {
      return Block.List({
        items: woven.map((item) =>
          (item.children ?? []).map(inlineFromTermTree)
        ),
      });
    }

    return block;
  });
};

const humanReaderNodes = (nodes: readonly RootContent[]) => {
  const audiences: string[] = [];
  const visible: RootContent[] = [];

  for (const node of nodes) {
    const tag =
      node.type === "html"
        ? /^<(?<closing>\/?)(?<name>HumanOnly|AgentOnly)>$/u.exec(
            node.value.trim()
          )
        : null;

    if (tag?.groups?.name !== undefined) {
      if (tag.groups.closing === "/") {
        if (audiences.pop() !== tag.groups.name) {
          throw new Error(
            "Mismatched reader audience. Audience wrappers must close in order. Fix: match the `HumanOnly` and `AgentOnly` tags in the page source."
          );
        }
      } else {
        audiences.push(tag.groups.name);
      }

      continue;
    }

    if (!audiences.includes("AgentOnly")) {
      visible.push(node);
    }
  }

  if (audiences.length > 0) {
    throw new Error(
      "Unclosed reader audience. A missing closing tag can hide later content. Fix: close the `HumanOnly` or `AgentOnly` tag in the page source."
    );
  }

  return visible;
};

const nonEmptyAttr = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();

  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
};

const positiveIntAttr = (value: string | undefined): number | undefined => {
  const trimmed = nonEmptyAttr(value);

  if (trimmed === undefined || !/^\d+$/u.test(trimmed)) {
    return undefined;
  }

  const parsed = Number(trimmed);

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const parseFigureBlock = (html: string): HomeBlock | undefined => {
  if (!html.startsWith("<figure") || !html.endsWith("</figure>")) {
    return undefined;
  }

  const document = parseDocument(html);

  const figure = DomUtils.getElementsByTagName("figure", document.children).at(
    0
  );

  if (figure === undefined) {
    return undefined;
  }

  const image = DomUtils.getElementsByTagName("img", figure.children).at(0);
  const src = nonEmptyAttr(image?.attribs.src);
  const alt = nonEmptyAttr(image?.attribs.alt);
  const width = positiveIntAttr(image?.attribs.width);
  const height = positiveIntAttr(image?.attribs.height);

  if (
    src === undefined ||
    alt === undefined ||
    width === undefined ||
    height === undefined
  ) {
    return undefined;
  }

  const darkSrc = nonEmptyAttr(
    DomUtils.getElementsByTagName("source", figure.children).find(
      (source) => source.attribs.media === "(prefers-color-scheme: dark)"
    )?.attribs.srcset
  );

  const className = nonEmptyAttr(figure.attribs.class);
  const base = { alt, height, src, width };
  const withClass = className === undefined ? base : { ...base, className };

  return Block.Figure(
    darkSrc === undefined ? withClass : { ...withClass, darkSrc }
  );
};

const parseHtmlHomeBlock = (
  nodes: readonly RootContent[],
  index: number,
  rawHtml: string
): { readonly advance: number; readonly block: HomeBlock } | undefined => {
  const prompt =
    /^<CopyPrompt id="(?<id>connect|mcp|cursor|skills|learn)" \/>$/u.exec(
      rawHtml
    );

  if (prompt?.groups?.id !== undefined) {
    return { advance: 0, block: Block.CopyPrompt({ id: prompt.groups.id }) };
  }

  const figure = parseFigureBlock(rawHtml);

  if (figure !== undefined) {
    return { advance: 0, block: figure };
  }

  const diagram = /^<Diagram alt="(?<alt>[^"]+)">$/u.exec(rawHtml);
  const code = nodes[index + 1];
  const closing = nodes[index + 2];

  if (
    diagram?.groups?.alt !== undefined &&
    code?.type === "code" &&
    closing?.type === "html" &&
    closing.value.trim() === "</Diagram>"
  ) {
    return {
      advance: 2,
      block: Block.Diagram({ alt: diagram.groups.alt, value: code.value }),
    };
  }

  return undefined;
};

export const compileReaderDocument = (
  source: string,
  targets: readonly LoreTermTarget[],
  page: { readonly heading: string; readonly route: string },
  glossary: readonly LoreTermTarget[] = []
) => {
  const root = unified()
    .use(remarkParse)
    .parse(linkGlossaryMarkdown(source, glossary, page.route));

  const first = root.children.at(0);

  if (
    first?.type !== "heading" ||
    first.depth !== 1 ||
    first.children.map(plainInline).join("") !== page.heading
  ) {
    throw new Error(
      `Reader source for ${page.route} must start with its single ${page.heading} heading`
    );
  }

  const blocks: HomeBlock[] = [];
  const nodes = humanReaderNodes(root.children.slice(1));

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];

    if (node === undefined) {
      throw new Error("Home parser returned a missing block");
    }

    if (node.type !== "html") {
      blocks.push(blockDocument(node));
      continue;
    }

    const parsed = parseHtmlHomeBlock(nodes, index, node.value.trim());

    if (parsed === undefined) {
      throw new Error(
        `Unsupported home component at line ${node.position?.start.line}; add an explicit typed component before building`
      );
    }

    blocks.push(parsed.block);
    index += parsed.advance;
  }

  return { blocks: weaveHomeTerms(blocks, targets, page.route) };
};
