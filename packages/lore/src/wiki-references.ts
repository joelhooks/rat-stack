import { Schema } from "effect";
import type { Nodes, Root, RootContent } from "mdast";

import {
  contentRoot,
  htmlLineAt,
  htmlTokens,
  visitContentNodes,
} from "./svx-ast.ts";
import type { WikiDiagnostic, WikiLocation } from "./wiki-links.ts";

export const explicitAnchor = /\s*\{#(?<id>[a-zA-Z][\w-]*)\}\s*$/u;

export interface RefTarget {
  readonly page: string;
  readonly id: string;
}

const LegacyRef = Schema.Struct({ id: Schema.String, page: Schema.String });

export const decodeLegacyRef = Schema.decodeUnknownSync(LegacyRef);

export const readLegacyRefs = (root: Root): readonly RefTarget[] => {
  const references: RefTarget[] = [];

  visitContentNodes(root, (node) => {
    if (node.type !== "html") {
      return;
    }

    for (const token of htmlTokens(node.value)) {
      if (token.kind === "open" && token.name === "Ref") {
        references.push(decodeLegacyRef(token.attributes));
      }
    }
  });

  return references;
};

const targetParts = /^(?<page>\/[^#\s]*|)(?:#(?<id>[a-zA-Z][\w-]*))?$/u;

export const refTarget = (
  attributes: Readonly<Record<string, string>>
): RefTarget | undefined => {
  const { page, id, target } = attributes;

  if (target === undefined) {
    return Object.keys(attributes).length === 2 &&
      page !== undefined &&
      page.startsWith("/") &&
      id !== undefined &&
      /^[a-zA-Z][\w-]*$/u.test(id)
      ? { page, id }
      : undefined;
  }

  const match = targetParts.exec(target)?.groups;

  return Object.keys(attributes).length === 1 &&
    match !== undefined &&
    target !== ""
    ? { page: match.page ?? "", id: match.id ?? "" }
    : undefined;
};

export interface WikiRef extends WikiLocation {
  readonly target: RefTarget;
  readonly start: number;
  readonly end: number;
}

const blockContainers = new Set<Nodes["type"]>([
  "root",
  "blockquote",
  "mdfxCallout",
  "listItem",
]);

export const readWikiRefs = (
  root: Root,
  file: string,
  standalone = false,
  emit?: (issue: WikiDiagnostic) => void
) => {
  const references: WikiRef[] = [];
  const diagnostics: WikiDiagnostic[] = [];

  const report =
    emit ??
    ((issue: WikiDiagnostic) => {
      diagnostics.push(issue);
    });

  const readTypedRef = (
    node: Extract<Nodes, { type: "mdfxComponent" }>,
    parent: Nodes | undefined
  ) => {
    const target = refTarget(node.data.attributes);
    const { start, end } = node.position ?? {};
    const line = start?.line ?? 1;

    if (
      standalone &&
      (parent === undefined || !blockContainers.has(parent.type))
    ) {
      report({
        file,
        line,
        severity: "error",
        what: "Ref must be a standalone block.",
        why: "A whole block cannot expand inside another element or sentence.",
        fix: "put the `<Ref>` on its own line with blank lines on both sides.",
      });
    } else if (
      target !== undefined &&
      start?.offset !== undefined &&
      end?.offset !== undefined
    ) {
      references.push({
        file,
        line,
        target,
        start: start.offset,
        end: end.offset,
      });
    }
  };

  const visit = (node: Nodes, parent?: Nodes): void => {
    if ("children" in node) {
      for (const child of node.children) {
        visit(child, node);
      }
    }

    if (node.type === "mdfxComponent" && node.name === "Ref") {
      readTypedRef(node, parent);

      return;
    }

    if (node.type !== "html") {
      return;
    }

    const lineAt = htmlLineAt(node.value, node.position?.start.line ?? 1);

    for (const token of htmlTokens(node.value)) {
      if (token.kind !== "open" || token.name !== "Ref") {
        continue;
      }

      const line = lineAt(token.start);

      const start = (node.position?.start.offset ?? 0) + token.start;
      const end = start + token.end - token.start;
      const target = refTarget(token.attributes);

      if (
        target === undefined ||
        !token.selfClosing ||
        Object.keys(token.attributes).some(
          (key) => !token.quotedAttributes.includes(key)
        )
      ) {
        report({
          file,
          line,
          severity: "error",
          what: "Invalid Ref attributes or closing tag.",
          why: "A Ref must name one page or block to quote.",
          fix: 'write `<Ref target="/page#anchor" />` with a quoted target and a self-closing tag.',
        });
      } else if (
        standalone &&
        (parent === undefined ||
          !blockContainers.has(parent.type) ||
          node.value.trim() !== node.value.slice(token.start, token.end))
      ) {
        report({
          file,
          line,
          severity: "error",
          what: "Ref must be a standalone block.",
          why: "A whole block cannot expand inside another element or sentence.",
          fix: "put the `<Ref>` on its own line with blank lines on both sides.",
        });
      } else {
        references.push({ file, line, target, start, end });
      }
    }
  };

  visit(root);

  return { references, diagnostics };
};

export interface RefDependency extends WikiLocation {
  readonly to: string;
}

export const referenceCycles = (
  graph: ReadonlyMap<string, readonly RefDependency[]>,
  emit?: (issue: WikiDiagnostic) => void,
  complete?: (key: string) => void
): readonly WikiDiagnostic[] => {
  const active = new Set<string>();
  const done = new Set<string>();
  const diagnostics: WikiDiagnostic[] = [];

  const report =
    emit ??
    ((issue: WikiDiagnostic) => {
      diagnostics.push(issue);
    });

  for (const start of graph.keys()) {
    if (done.has(start)) {
      continue;
    }

    const stack = [{ route: start, edges: (graph.get(start) ?? []).values() }];
    active.add(start);

    while (stack.length > 0) {
      const entry = stack.at(-1);

      if (entry === undefined) {
        break;
      }

      const next = entry.edges.next();

      if (next.done === true) {
        active.delete(entry.route);
        done.add(entry.route);
        complete?.(entry.route);
        stack.pop();
        continue;
      }

      const { file, line, to } = next.value;

      if (active.has(to)) {
        const path = stack.map(({ route }) => route);
        const cycle = [...path.slice(path.indexOf(to)), to].join(" → ");
        report({
          file,
          line,
          severity: "error",
          what: `Ref cycle: ${cycle}.`,
          why: "The quoted content would expand into itself.",
          fix: `remove the \`<Ref>\` to \`${to}\` or reference a block that does not lead back to this one.`,
        });
      } else if (!done.has(to) && graph.has(to)) {
        active.add(to);
        stack.push({ route: to, edges: (graph.get(to) ?? []).values() });
      }
    }
  }

  return diagnostics;
};

export const selectBlockNodes = (
  node: Nodes,
  block: { readonly start: number; readonly end: number }
): readonly RootContent[] | undefined => {
  if (
    node.type === "paragraph" &&
    node.position?.start.offset === block.start &&
    node.position.end.offset === block.end
  ) {
    return [structuredClone(node)];
  }

  if (node.type === "list") {
    const index = node.children.findIndex(
      (item) =>
        item.position?.start.offset === block.start &&
        item.position.end.offset === block.end
    );

    const item = node.children[index];

    if (item !== undefined) {
      return [
        structuredClone({
          ...node,
          children: [item],
          start: node.ordered === true ? (node.start ?? 1) + index : node.start,
        }),
      ];
    }
  }

  if ("children" in node) {
    for (const child of node.children) {
      const found = selectBlockNodes(child, block);

      if (found !== undefined) {
        return found;
      }
    }
  }

  return undefined;
};

export const stripExplicitIds = (nodes: readonly RootContent[]) => {
  visitContentNodes(contentRoot(nodes), (node) => {
    if (
      (node.type === "heading" ||
        node.type === "paragraph" ||
        node.type === "listItem") &&
      node.data?.mdfxAnchor !== undefined
    ) {
      const { mdfxAnchor: _anchor, ...data } = node.data;
      node.data = data;
    }

    if (
      (node.type === "paragraph" || node.type === "listItem") &&
      node.children.at(-1)?.type === "text"
    ) {
      const last = node.children.at(-1);

      if (last?.type === "text") {
        last.value = last.value.replace(explicitAnchor, "");
      }
    }
  });
};
