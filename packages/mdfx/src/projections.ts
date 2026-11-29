import type { Blockquote, Html, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

import type { MdfxComponent, MdfxDocument } from "./nodes.ts";

const stringify = unified().use(remarkGfm).use(remarkStringify).freeze();

const entities = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
  ["{", "&#123;"],
  ["}", "&#125;"],
  ["\n", "&#10;"],
  ["\r", "&#13;"],
]);

const escapeAttribute = (value: string) =>
  value.replaceAll(
    /[&<>"'{}\r\n]/gu,
    (character) => entities.get(character) ?? character
  );

const escapeSvelteText = (value: string) =>
  value.replaceAll(
    /[&<>{}]/gu,
    (character) => entities.get(character) ?? character
  );

const html = (value: string): Html => ({ type: "html", value });

const svelteOpening = (node: MdfxComponent): Html => {
  const attrs = Object.entries(node.data.attributes).map(
    ([key, value]) => ` ${key}="${escapeAttribute(value)}"`
  );

  return html(
    `<${node.name}${attrs.join("")}${node.data.selfClosing ? " /" : ""}>`
  );
};

export const project = (
  children: readonly RootContent[],
  mode: "plain" | "svelte"
): RootContent[] =>
  children.flatMap((node): RootContent[] => {
    if (node.type === "mdfxComponent") {
      if (mode === "plain") {
        return node.data.text === undefined
          ? project(node.children, mode)
          : [
              {
                children: [{ type: "text", value: node.data.text }],
                type: "paragraph",
              },
            ];
      }

      return node.data.selfClosing
        ? [svelteOpening(node)]
        : [
            svelteOpening(node),
            ...project(node.children, mode),
            html(`</${node.name}>`),
          ];
    }

    if (node.type === "mdfxCallout") {
      const label = `${node.tone.charAt(0).toUpperCase()}${node.tone.slice(1)}:`;

      const labelled = {
        children: [
          { children: [{ type: "text", value: label }], type: "strong" },
        ],
        type: "paragraph",
      } satisfies RootContent;

      const quote: Blockquote = {
        children: [labelled, ...node.children],
        type: "blockquote",
      };

      return [
        Object.assign(quote, { children: project(quote.children, mode) }),
      ];
    }

    if (
      mode === "svelte" &&
      (node.type === "text" || node.type === "inlineCode")
    ) {
      return [{ ...node, value: escapeSvelteText(node.value) }];
    }

    if (mode === "svelte" && node.type === "html") {
      return [
        {
          ...node,
          value: node.value.replaceAll(
            /[{}]/gu,
            (character) => entities.get(character) ?? character
          ),
        },
      ];
    }

    if ("children" in node) {
      const copy = { ...node };

      return [Object.assign(copy, { children: project(node.children, mode) })];
    }

    return [node];
  });

export const mdfxPlainText = (document: MdfxDocument): string =>
  stringify.stringify({
    ...document.root,
    children: project(document.root.children, "plain"),
  });
