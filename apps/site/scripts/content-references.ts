import {
  decodeLegacyRef,
  readLegacyRefs,
  selectBlockNodes,
  stripExplicitIds,
} from "@rat-stack/lore/wiki-compiler";
import type { RootContent } from "mdast";

import type { ComponentDefinition } from "./component-registry.ts";
import type { BlockIndex } from "./content-blocks.ts";
import { buildError, violation } from "./content-error.ts";
import {
  contentRoot,
  htmlTokens,
  parseContentMarkdown,
  parseContentMarkdownReadonly,
  visitContentNodes,
} from "./svx-ast.ts";

export const resolveReferencedBlock = (
  attributes: Readonly<Record<string, string>>,
  sourcePath: string,
  index: BlockIndex
) => {
  const ref = decodeLegacyRef(attributes);
  const page = index.get(ref.page);
  const block = page?.blocks.find((candidate) => candidate.id === ref.id);

  if (page === undefined || block === undefined) {
    throw buildError(
      "block reference",
      sourcePath,
      violation(
        `Missing block reference ${ref.page}#${ref.id}.`,
        "A Ref quotes a block from another page, and that block does not exist.",
        `add \`{#${ref.id}}\` to the end of the paragraph on ${ref.page}, or point \`id\` at an existing block.`
      )
    );
  }

  return {
    block,
    id: ref.id,
    page: ref.page,
    source: page.source,
    root: page.root,
    title: page.title,
  };
};

export const extractBlockReferences = (source: string) =>
  source.includes("<Ref")
    ? readLegacyRefs(parseContentMarkdownReadonly(source))
    : [];

export const validateBlockReferences = (
  pages: readonly { readonly rawText: string; readonly sourcePath: string }[],
  index: BlockIndex
): void => {
  for (const page of pages) {
    for (const { id, page: target } of extractBlockReferences(page.rawText)) {
      resolveReferencedBlock({ id, page: target }, page.sourcePath, index);
    }
  }
};

const blockNodes = (
  ref: ReturnType<typeof resolveReferencedBlock>,
  sourcePath: string
) => {
  const root = ref.root ?? parseContentMarkdown(ref.source);
  const nodes = selectBlockNodes(root, ref.block);

  if (nodes === undefined) {
    throw buildError(
      "block reference",
      sourcePath,
      violation(
        `Block ${ref.page}#${ref.id} has no source node.`,
        "The Ref cannot quote a block it cannot find in the source.",
        `put \`{#${ref.id}}\` at the end of a plain paragraph or list item on ${ref.page}.`
      )
    );
  }

  stripExplicitIds(nodes);

  const definitions = new Map(
    root.children
      .filter((node) => node.type === "definition")
      .map((node) => [node.identifier, node])
  );

  visitContentNodes(contentRoot(nodes), (node) => {
    if ("children" in node) {
      // SAFETY: Replacing linkReference/imageReference with link/image preserves each parent's phrasing-content constraint.
      const children = node.children as RootContent[];

      for (const [position, child] of children.entries()) {
        if (child.type === "linkReference" || child.type === "imageReference") {
          const definition = definitions.get(child.identifier);

          if (definition !== undefined) {
            children[position] =
              child.type === "linkReference"
                ? {
                    children: child.children,
                    title: definition.title,
                    type: "link",
                    url: definition.url,
                  }
                : {
                    alt: child.alt,
                    title: definition.title,
                    type: "image",
                    url: definition.url,
                  };
          }
        }
      }
    }

    if (
      node.type === "html" &&
      htmlTokens(node.value).some((token) => token.name === "Ref")
    ) {
      throw buildError(
        "block reference",
        sourcePath,
        violation(
          `Block ${ref.page}#${ref.id} contains a nested Ref.`,
          "Quoting a quote hides the original source.",
          'reference the original block directly with `<Ref page="..." id="..."/>`.'
        )
      );
    }
  });

  return nodes;
};

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;");

export const refIndexComponent: ComponentDefinition = {
  agent: () => [],
  human(input) {
    const ref = decodeLegacyRef(input.attributes);

    return [
      {
        type: "html",
        value: `<Ref page="${escapeHtml(ref.page)}" id="${escapeHtml(ref.id)}"/>`,
      },
    ];
  },
};

export const createRefComponent = (index: BlockIndex): ComponentDefinition => ({
  agent(input, context) {
    if (input.placement !== "block") {
      throw buildError(
        "block reference",
        context.sourcePath,
        violation(
          "Ref requires a standalone block.",
          "A Ref renders a whole quoted block, which cannot sit inside a sentence.",
          'put `<Ref page="..." id="..."/>` on its own line with blank lines around it.'
        )
      );
    }

    const ref = resolveReferencedBlock(
      input.attributes,
      context.sourcePath,
      index
    );

    return [
      ...blockNodes(ref, context.sourcePath),
      {
        children: [
          {
            children: [{ type: "text", value: `from ${ref.title}` }],
            type: "link",
            url: `${ref.page}#${ref.id}`,
          },
        ],
        type: "paragraph",
      },
    ];
  },
  human(input, context) {
    if (input.placement !== "block") {
      throw buildError(
        "block reference",
        context.sourcePath,
        violation(
          "Ref requires a standalone block.",
          "A Ref renders a whole quoted block, which cannot sit inside a sentence.",
          'put `<Ref page="..." id="..."/>` on its own line with blank lines around it.'
        )
      );
    }

    const ref = resolveReferencedBlock(
      input.attributes,
      context.sourcePath,
      index
    );

    return [
      { type: "html", value: '<div class="block-transclusion">' },
      ...blockNodes(ref, context.sourcePath),
      {
        type: "html",
        value: `<small class="block-attribution"><a href="${escapeHtml(`${ref.page}#${ref.id}`)}">from ${escapeHtml(ref.title)}</a></small>\n</div>`,
      },
    ];
  },
});
