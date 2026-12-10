// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build-only block IDs use SHA-256.
import { createHash } from "node:crypto";

import {
  availableAnchor,
  explicitAnchor,
  normalizeBlockText,
  sourceBlockText,
} from "@rat-stack/lore/wiki-compiler";
import { Effect } from "effect";
import type { Root } from "mdast";
import type { Plugin } from "unified";

import { buildError, violation } from "./content-lib.ts";
import { markdownHast } from "./markdown-html.ts";
import { parseContentMarkdownReadonly, visitContentNodes } from "./svx-ast.ts";

interface BlockNode {
  readonly type: string;
  readonly tagName?: string;
  value?: string;
  readonly position?:
    | {
        readonly start: {
          readonly offset?: number | undefined;
          readonly line: number;
          readonly column: number;
        };
        readonly end: {
          readonly offset?: number | undefined;
          readonly line: number;
          readonly column: number;
        };
      }
    | undefined;
  properties?: Record<string, string>;
  children?: BlockNode[];
}

export interface ContentBlock {
  readonly end: number;
  readonly id: string;
  readonly start: number;
  readonly text: string;
}

export interface BlockPage {
  readonly routePath: string;
  readonly title: string;
  readonly rawText: string;
  readonly root?: Root;
  readonly cachedBlocks?: readonly ContentBlock[];
}

const explicitText = (node: BlockNode): BlockNode | undefined => {
  const children = node.children ?? [];

  if (node.tagName === "li") {
    const first = children.find(
      (child) => child.type !== "text" || child.value?.trim() !== ""
    );

    if (first?.tagName === "p") {
      return explicitText(first);
    }

    const boundary = children.findIndex(
      (child) => child.tagName === "ul" || child.tagName === "ol"
    );

    const inlineChildren =
      boundary === -1 ? children : children.slice(0, boundary);

    return inlineChildren.findLast(
      (child) => child.type === "text" && child.value?.trim() !== ""
    );
  }

  const last = children.at(-1);

  return last?.type === "text" ? last : undefined;
};

const explicitId = (node: BlockNode) =>
  explicitAnchor.exec(explicitText(node)?.value ?? "")?.groups?.id;

const nodeText = (node: BlockNode): string =>
  node.value ?? (node.children ?? []).map(nodeText).join("");

const sourceBlockTexts = (root: Root) => {
  const texts = new Map<string, string>();

  visitContentNodes(root, (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (
      (node.type === "paragraph" || node.type === "listItem") &&
      start !== undefined &&
      end !== undefined
    ) {
      texts.set(`${start}:${end}`, sourceBlockText(node));
    }
  });

  return texts;
};

export const paragraphAnchors =
  (
    source: string,
    blocks: ContentBlock[] = [],
    root?: Root
  ): Plugin<[], BlockNode> =>
  () =>
  (tree) => {
    const texts = sourceBlockTexts(
      root ?? parseContentMarkdownReadonly(source)
    );

    const used = new Set<string>();
    const explicit = new Set<string>();
    const explicitIds = new Map<BlockNode, string>();

    const reserve = (node: BlockNode, parent?: BlockNode): void => {
      const inheritedMarker =
        parent?.tagName === "li" && explicitText(parent) === explicitText(node);

      if ((node.tagName === "p" || node.tagName === "li") && !inheritedMarker) {
        const id = explicitId(node);

        if (id !== undefined) {
          if (explicit.has(id)) {
            throw buildError(
              "block anchor",
              "content",
              violation(
                `Duplicate explicit block ID ${id}.`,
                "A Ref must resolve to exactly one block.",
                `rename one \`{#${id}}\` anchor so each ID on the page is unique.`
              )
            );
          }

          explicit.add(id);
          explicitIds.set(node, id);
        }
      }

      if (node.properties?.id !== undefined) {
        used.add(node.properties.id);
      }

      for (const child of node.children ?? []) {
        reserve(child, node);
      }

      if (explicitIds.has(node)) {
        const marker = explicitText(node);

        if (marker?.value !== undefined) {
          marker.value = marker.value.replace(explicitAnchor, "");
        }
      }
    };

    reserve(tree);

    const visit = (node: BlockNode): void => {
      if (node.tagName === "p" || node.tagName === "li") {
        const ownId = node.properties?.id ?? explicitIds.get(node);

        const start = node.position?.start.offset;
        const end = node.position?.end.offset;

        const text = normalizeBlockText(
          texts.get(`${start}:${end}`) ?? nodeText(node)
        );

        const base =
          ownId ??
          `${node.tagName}-${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;

        const id =
          node.properties?.id ??
          availableAnchor(
            base,
            used,
            ownId === undefined ? explicit : undefined
          );

        used.add(id);
        node.properties = { ...node.properties, id };

        if (start !== undefined && end !== undefined) {
          blocks.push({
            end,
            id,
            start,
            text,
          });
        }

        for (const child of node.children ?? []) {
          visit(child);
        }

        node.children?.push({
          children: [{ type: "text", value: "¶" }],
          properties: {
            "aria-label": "Link to this paragraph",
            class: "paragraph-link",
            href: `#${id}`,
          },
          tagName: "a",
          type: "element",
        });

        return;
      }

      for (const child of node.children ?? []) {
        visit(child);
      }
    };

    visit(tree);
  };

export const buildBlockIndex = (pages: readonly BlockPage[]) =>
  Effect.forEach((page: BlockPage) => {
    if (page.cachedBlocks !== undefined) {
      return Effect.succeed([
        page.routePath,
        {
          blocks: [...page.cachedBlocks],
          root: page.root,
          source: page.rawText,
          title: page.title,
        },
      ] as const);
    }

    const blocks: ContentBlock[] = [];

    return Effect.try({
      catch: (cause) => buildError("block index", page.routePath, cause),
      try: () =>
        markdownHast(page.rawText, {
          rehypePlugins: [paragraphAnchors(page.rawText, blocks, page.root)],
          root: page.root,
          sourcePath: page.routePath,
        }),
    }).pipe(
      Effect.map(
        () =>
          [
            page.routePath,
            {
              blocks,
              source: page.rawText,
              root: page.root,
              title: page.title,
            },
          ] as const
      )
    );
  })(pages).pipe(Effect.map((entries) => new Map(entries)));

export type BlockIndex = Effect.Success<ReturnType<typeof buildBlockIndex>>;

export const contentBlocksFor = (index: BlockIndex, route: string) =>
  index.get(route)?.blocks ?? [];
