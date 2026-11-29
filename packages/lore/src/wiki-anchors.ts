import { Effect } from "effect";
import { Hex } from "effect/encoding";
import type {
  Heading,
  List,
  ListItem,
  Nodes,
  Paragraph,
  Root,
  RootContent,
} from "mdast";

import {
  htmlLineAt,
  htmlPlainText,
  htmlTokens,
  visitContentNodes,
} from "./svx-ast.ts";
import type { WikiDiagnostic } from "./wiki-links.ts";
import { explicitAnchor } from "./wiki-references.ts";

export const headingSlug = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "") || "section";

export const availableAnchor = (
  base: string,
  used: ReadonlySet<string>,
  reserved?: ReadonlySet<string>
) => {
  let id = base;
  let suffix = 2;

  while (used.has(id) || reserved?.has(id) === true) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return id;
};

export const sourceBlockText = (node: Nodes): string => {
  if (node.type === "html") {
    return htmlPlainText(node.value);
  }

  if (node.type === "paragraph") {
    return node.children
      .map((child, index) =>
        child.type === "text" && index === node.children.length - 1
          ? child.value.replace(explicitAnchor, "")
          : sourceBlockText(child)
      )
      .join("");
  }

  if (node.type === "image" || node.type === "imageReference") {
    return node.alt ?? "";
  }

  if ("value" in node) {
    return node.value;
  }

  if ("children" in node) {
    const separator =
      node.type === "list" ||
      node.type === "listItem" ||
      node.type === "blockquote"
        ? "\n"
        : "";

    return node.children.map(sourceBlockText).join(separator);
  }

  return node.type === "break" ? "\n" : "";
};

export const normalizeBlockText = (text: string) =>
  text.normalize("NFC").replaceAll(/\s+/gu, " ").trim();

export const hashBlockAnchor = (tag: "p" | "li", text: string) =>
  Effect.promise(() =>
    crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(normalizeBlockText(text))
    )
  ).pipe(
    Effect.map((digest) => {
      const hex = Hex.encode(new Uint8Array(digest, 0, 6));

      return `${tag}-${hex}`;
    })
  );

const headingText = (node: Nodes) => {
  const parts: string[] = [];

  visitContentNodes(node, (child) => {
    if (
      child.type === "text" ||
      child.type === "inlineCode" ||
      child.type === "html"
    ) {
      parts.push(child.value);
    } else if (child.type === "break") {
      parts.push("\n");
    }
  });

  return parts.join("");
};

interface WikiBlock {
  readonly start: number;
  readonly end: number;
  readonly node: RootContent;
}

const standaloneItem = (list: List, item: ListItem, index: number): List => ({
  ...list,
  children: [item],
  start: list.ordered === true ? (list.start ?? 1) + index : list.start,
});

const isTightList = (list: List) =>
  list.spread !== true &&
  !list.children.some((item) => item.spread ?? item.children.length > 1);

export const collectAnchors = Effect.fn("collectWikiAnchors")(
  function* collectAnchors(
    root: Root,
    file: string,
    report: (issue: WikiDiagnostic) => void,
    authoredSource: boolean
  ) {
    const anchors = new Set<string>();
    const blocks = new Map<string, WikiBlock>();
    const explicit = new Set<string>();
    const explicitBlocks = new Map<Nodes, string>();

    const blockCandidates: {
      tag: "p" | "li";
      source: Nodes;
      node: RootContent;
      line: number;
    }[] = [];

    const headings: {
      depth: number;
      term: string;
      line: number;
      authored: string | undefined;
    }[] = [];

    const markExplicit = (node: Heading | Paragraph | ListItem) => {
      const id = node.data?.mdfxAnchor?.id;

      if (id !== undefined) {
        explicit.add(id);
        explicitBlocks.set(node, id);
      }
    };

    const markLegacyExplicit = (
      node: Extract<Nodes, { type: "paragraph" }>,
      owner: Nodes,
      line: number
    ) => {
      const marker = node.children.at(-1);
      const text = marker?.type === "text" ? marker.value : "";
      const id = explicitAnchor.exec(text)?.groups?.id;

      if (id !== undefined) {
        if (explicit.has(id)) {
          report({
            file,
            line,
            severity: "error",
            what: `Duplicate wiki anchor ${id}.`,
            why: "A link or Ref must name exactly one location on its page.",
            fix: `rename the second \`${id}\` anchor in ${file}.`,
          });
          explicitBlocks.set(owner, id);

          return;
        }

        explicit.add(id);
        explicitBlocks.set(owner, id);
      } else if (/\{#[^\n]*$/u.test(text)) {
        report({
          file,
          line: marker?.position?.end.line ?? line,
          severity: "error",
          what: "Malformed explicit wiki anchor.",
          why: "An explicit anchor must end a paragraph or list item and start with a letter.",
          fix: "use the form `{#anchor-id}` at the end of the block.",
        });
      }
    };

    const visit = (
      node: Nodes,
      parent?: Nodes,
      index = 0,
      tight = false
    ): void => {
      const line = node.position?.start.line ?? 1;
      collectNode(node, parent, index, tight, line);

      if ("children" in node) {
        const childTight = node.type === "list" ? isTightList(node) : tight;

        for (const [i, child] of node.children.entries()) {
          visit(child, node, i, childTight);
        }
      }
    };

    const collectNode = (
      node: Nodes,
      parent: Nodes | undefined,
      index: number,
      tight: boolean,
      line: number
    ) => {
      if (node.type === "heading") {
        markExplicit(node);
        headings.push({
          depth: node.depth,
          term: headingText(node),
          line,
          authored: node.data?.mdfxAnchor?.id,
        });
      } else if (node.type === "html") {
        const lineAt = htmlLineAt(node.value, line);

        for (const { attributes, start } of htmlTokens(node.value)) {
          const { id } = attributes;

          if (id === undefined) {
            continue;
          }

          if (anchors.has(id)) {
            report({
              file,
              line: lineAt(start),
              severity: "error",
              what: `Duplicate wiki anchor ${id}.`,
              why: "A link or Ref must name exactly one location on its page.",
              fix: `rename the second \`${id}\` anchor in ${file}.`,
            });
          }

          anchors.add(id);
        }
      } else if (node.type === "paragraph") {
        if (authoredSource) {
          markExplicit(node);
        } else {
          const owner =
            parent?.type === "listItem" && index === 0 ? parent : node;

          markLegacyExplicit(node, owner, line);
        }

        if (!(parent?.type === "listItem" && tight)) {
          blockCandidates.push({ tag: "p", source: node, node, line });
        }
      } else if (node.type === "listItem" && parent?.type === "list") {
        markExplicit(node);
        blockCandidates.push({
          tag: "li",
          source: node,
          node: standaloneItem(parent, node, index),
          line,
        });
      }
    };

    visit(root);

    const nextSuffix = new Map<string, number>();

    const allocate = (base: string, reserved?: ReadonlySet<string>) => {
      let id = base;

      if (anchors.has(id) || reserved?.has(id) === true) {
        let suffix = nextSuffix.get(base) ?? 2;
        id = `${base}-${suffix}`;

        while (anchors.has(id) || reserved?.has(id) === true) {
          suffix += 1;
          id = `${base}-${suffix}`;
        }

        nextSuffix.set(base, suffix + 1);
      }

      anchors.add(id);

      return id;
    };

    const hashWork = blockCandidates.map((block) => {
      const authored = explicitBlocks.get(block.source);

      const base =
        authored === undefined
          ? Effect.suspend(() =>
              hashBlockAnchor(block.tag, sourceBlockText(block.source))
            )
          : Effect.succeed(authored);

      return base.pipe(Effect.map((id) => ({ ...block, authored, base: id })));
    });

    const candidates = yield* Effect.all(hashWork, { concurrency: 16 });

    const claimedExplicit = new Set<string>();

    for (const { source, node, authored, base, line } of candidates) {
      if (authored !== undefined && claimedExplicit.has(authored)) {
        continue;
      }

      if (authored !== undefined) {
        claimedExplicit.add(authored);
      }

      if (authored !== undefined && anchors.has(authored)) {
        report({
          file,
          line,
          severity: "error",
          what: `Duplicate wiki anchor ${authored}.`,
          why: "The explicit anchor collides with an existing element ID.",
          fix: `rename the explicit anchor in ${file}.`,
        });
        continue;
      }

      const id = allocate(base, authored === undefined ? explicit : undefined);
      const start = source.position?.start.offset;
      const end = source.position?.end.offset;

      if (start !== undefined && end !== undefined) {
        blocks.set(id, { start, end, node });
      }
    }

    const headingIds: string[] = [];

    const terms = headings.flatMap(({ depth, term, line, authored }) => {
      if (authored !== undefined && anchors.has(authored)) {
        report({
          file,
          line,
          severity: "error",
          what: `Duplicate wiki anchor ${authored}.`,
          why: "The explicit anchor collides with an existing element ID.",
          fix: `rename the explicit anchor in ${file}.`,
        });
      }

      const base = authored ?? headingSlug(term);
      const id = authored === undefined ? allocate(base, explicit) : base;
      anchors.add(id);
      headingIds.push(id);

      if (id !== base) {
        report({
          file,
          line,
          severity: "warning",
          what: `Heading uses suffixed wiki anchor ${id}.`,
          why: `The anchor ${base} already names another location.`,
          fix: `link to \`#${id}\` or rename the heading.`,
        });
      }

      return depth === 2 ? [{ id, term }] : [];
    });

    return { anchors, blocks, headingIds, terms };
  }
);
