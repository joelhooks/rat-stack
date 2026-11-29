import type { Heading, ListItem, Nodes, Paragraph, Root, Text } from "mdast";

import { diagnostic } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";
import type { sourcePosition } from "./source.ts";

export interface MdfxAnchor {
  readonly id: string;
}

declare module "mdast" {
  interface HeadingData {
    readonly mdfxAnchor?: MdfxAnchor;
  }

  interface ParagraphData {
    readonly mdfxAnchor?: MdfxAnchor;
  }

  interface ListItemData {
    readonly mdfxAnchor?: MdfxAnchor;
  }
}

export interface AnchorMarker {
  readonly start: number;
  readonly id: string;
}

interface Placement {
  readonly block: Heading | Paragraph;
  readonly owner: Heading | Paragraph | ListItem;
  readonly retained: string;
  readonly text: Text;
}

const terminalMarker = / \{#[^{}\r\n]*\}[\t ]*$/u;

const anchorId = /^[a-z][a-z0-9-]*$/u;

const placements = (root: Root, source: string) => {
  const entries = new Map<number, Placement>();
  const lineTail = /[\t ]*(?:\r\n|[\r\n]|$)/uy;

  const register = (block: Heading | Paragraph, parent: Nodes | undefined) => {
    const text = block.children.at(-1);
    const end = text?.position?.end.offset;

    if (text?.type !== "text" || end === undefined) {
      return;
    }

    const match = terminalMarker.exec(text.value);

    if (!match) {
      return;
    }

    const start = end - match[0].length;
    lineTail.lastIndex = end;

    if (!source.startsWith(match[0], start) || !lineTail.test(source)) {
      return;
    }

    const owner =
      block.type === "paragraph" &&
      parent?.type === "listItem" &&
      parent.children.at(-1) === block
        ? parent
        : block;

    entries.set(start + 1, {
      block,
      owner,
      retained: text.value.slice(0, match.index),
      text,
    });
  };

  const walk = (node: Nodes, parent?: Nodes): void => {
    if (node.type === "heading" || node.type === "paragraph") {
      register(node, parent);
    }

    if ("children" in node) {
      for (const child of node.children) {
        walk(child, node);
      }
    }
  };

  walk(root);

  return entries;
};

const anchorBlock = (
  { block, owner, retained, text }: Placement,
  id: string
): void => {
  const data = { ...owner.data, mdfxAnchor: { id }, hProperties: { id } };
  owner.data = data;

  if (retained === "") {
    block.children.pop();
  } else {
    text.value = retained;
  }
};

export const applyAnchors = (
  root: Root,
  source: string,
  markers: readonly AnchorMarker[],
  point: ReturnType<typeof sourcePosition>,
  sourcePath: string
): readonly MdfxDiagnostic[] => {
  if (markers.length === 0) {
    return [];
  }

  const known = new Set<string>();
  const locations = placements(root, source);
  const diagnostics: MdfxDiagnostic[] = [];

  for (const { id, start } of markers) {
    const location = point(start);
    const placement = locations.get(start);

    if (!anchorId.test(id)) {
      diagnostics.push(
        diagnostic(
          "BadAnchor",
          sourcePath,
          location,
          `Invalid anchor id \`${id}\``,
          "An anchor starts with a lowercase letter and uses only lowercase letters, digits, and hyphens",
          "use a marker such as `{#claim-2}`"
        )
      );
    } else if (placement === undefined) {
      diagnostics.push(
        diagnostic(
          "BadAnchor",
          sourcePath,
          location,
          `Misplaced anchor \`${id}\``,
          "Only a heading, paragraph, or list item can own a trailing anchor",
          "put ` {#claim}` at the end of the block or wrap the marker in backticks"
        )
      );
    } else if (known.has(id)) {
      diagnostics.push(
        diagnostic(
          "DuplicateAnchor",
          sourcePath,
          location,
          `Duplicate anchor \`${id}\``,
          "An anchor id must identify one block in the document",
          `rename the second \`{#${id}}\` marker`
        )
      );
    } else {
      known.add(id);
      anchorBlock(placement, id);
    }
  }

  return diagnostics;
};
