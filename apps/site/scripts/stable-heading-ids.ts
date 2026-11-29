import { availableAnchor, headingSlug } from "@rat-stack/lore/wiki-compiler";
import { Predicate } from "effect";

type HastPropertyValue =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly (string | number)[];

export interface HastNode {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  properties?: Record<string, HastPropertyValue>;
  children?: HastNode[];
}

export const nodeText = (node: HastNode): string =>
  node.value ?? (node.children ?? []).map(nodeText).join("");

export const stableHeadingIds = (): ((tree: HastNode) => void) => (tree) => {
  const used = new Set<string>();

  const reserve = (node: HastNode): void => {
    const id = node.properties?.id;

    if (Predicate.isString(id)) {
      used.add(id);
    }

    for (const child of node.children ?? []) {
      reserve(child);
    }
  };

  reserve(tree);

  const visit = (node: HastNode): void => {
    if (
      !Predicate.isString(node.properties?.id) &&
      node.tagName !== undefined &&
      /^h[1-6]$/u.test(node.tagName)
    ) {
      const id = availableAnchor(headingSlug(nodeText(node)), used);

      used.add(id);
      node.properties = { ...node.properties, id };
    }

    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  visit(tree);
};
