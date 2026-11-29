import { Effect, Result, Schema, SchemaIssue } from "effect";
import type { Root, RootContent } from "mdast";

import { applyAnchors } from "./anchors.ts";
import { diagnostic, MdfxDiagnostics } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";
import { convertAlerts } from "./nodes.ts";
import type { MdfxComponent, MdfxDocument } from "./nodes.ts";
import { registered } from "./registry.ts";
import type { MdfxRegistry } from "./registry.ts";
import {
  parseMarkdown,
  readFrontmatter,
  rewrite,
  sourcePosition,
  visit,
} from "./source.ts";
import {
  barePlaceholder,
  inspectSyntax,
  marker,
  markerEdit,
  offsetIn,
  pascalCase,
  readAttributes,
} from "./tags.ts";
import type { MdfxTag } from "./tags.ts";

export interface MdfxOptions {
  readonly registry: MdfxRegistry;
  readonly sourcePath: string;
}

type Point = NonNullable<Root["position"]>["start"];

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

type RenderedFields = Partial<
  Readonly<Record<"alt" | "title" | "url", string | null | undefined>>
>;

const renderedFields = (
  node: Root | RootContent
): RenderedFields | undefined => {
  if (node.type === "image" || node.type === "imageReference") {
    return {
      alt: node.alt,
      title: node.type === "image" ? node.title : undefined,
      url: node.type === "image" ? node.url : undefined,
    };
  }

  if (node.type === "link" || node.type === "definition") {
    return { title: node.title, url: node.url };
  }

  return undefined;
};

const isPathKey = Schema.is(Schema.Struct({ key: Schema.PropertyKey }));

const validateTag = (
  tag: MdfxTag,
  options: MdfxOptions,
  point: (offset: number) => Point,
  diagnostics: MdfxDiagnostic[],
  nested: boolean
): MdfxComponent | undefined => {
  const { name } = tag;
  const location = point(tag.start);

  const report = (
    code: MdfxDiagnostic["code"],
    what: string,
    why: string,
    fix: string
  ) => {
    diagnostics.push(
      diagnostic(code, options.sourcePath, location, what, why, fix)
    );
  };

  if (tag.forbidden) {
    report(
      "ForbiddenTag",
      `Forbidden tag \`${tag.spelling}\``,
      "MDFX does not run document scripts, styles or Svelte directives",
      "remove the tag and move its behavior into a registered component"
    );

    return undefined;
  }

  if (!pascalCase(name)) {
    report(
      "BadTag",
      `Invalid component name \`${name}\``,
      "Component names must be PascalCase",
      "use a PascalCase component name or put the literal tag in backticks"
    );

    return undefined;
  }

  const definition = registered(options.registry, name);

  if (!definition) {
    if (!tag.ownLine && barePlaceholder(tag)) {
      report(
        "Placeholder",
        `Unregistered prose placeholder \`${name}\``,
        "A bare PascalCase tag is reserved for components",
        "wrap the placeholder in backticks"
      );
    } else {
      report(
        "UnknownTag",
        `Unknown component \`${name}\``,
        "The MDFX registry does not define this name",
        "register the component or wrap the literal tag in backticks"
      );
    }

    return undefined;
  }

  if (!tag.ownLine && !nested) {
    report(
      "InlineComponent",
      `Inline component \`${name}\``,
      "MDFX components are block-level",
      "put it on its own line with at most three leading spaces and no tabs"
    );
  }

  const attributes = readAttributes(tag);

  if (!attributes) {
    report(
      "BadTag",
      `Malformed component tag \`${name}\``,
      "Only unique, quoted string attributes are allowed, and closing tags take no attributes",
      'use `<Name key="value" />` or a matching opening and closing tag'
    );

    return undefined;
  }

  if (tag.closing) {
    return undefined;
  }

  const decoded = definition.decode(attributes.attributes);

  if (Result.isFailure(decoded)) {
    for (const issue of formatIssues(decoded.failure).issues) {
      const schemaPath = (issue.path ?? []).map((segment) =>
        String(isPathKey(segment) ? segment.key : segment)
      );

      diagnostics.push({
        ...diagnostic(
          "BadProps",
          options.sourcePath,
          location,
          `Invalid props for \`${name}\` at \`${schemaPath.join(".") || "<root>"}\``,
          `Schema rejected the props (${issue.message})`,
          "change the quoted attributes to match the registered Schema"
        ),
        schemaPath,
      });
    }

    return undefined;
  }

  const { text, props } = decoded.success;

  return {
    children: [],
    data: text === undefined ? attributes : { ...attributes, text },
    name,
    position: { end: point(tag.end), start: point(tag.start) },
    props,
    type: "mdfxComponent",
  };
};

interface StitchOptions {
  readonly sourcePath: string;
  readonly tags: readonly MdfxTag[];
  readonly point: (offset: number) => Point;
  readonly components: ReadonlyMap<number, MdfxComponent>;
  readonly registry: MdfxRegistry;
  readonly diagnostics: MdfxDiagnostic[];
}

interface Frame {
  readonly tag: MdfxTag;
  readonly children: RootContent[];
  readonly component: MdfxComponent | undefined;
}

const unmatchedOpening = (options: StitchOptions, tag: MdfxTag): void => {
  options.diagnostics.push(
    diagnostic(
      "UnmatchedTag",
      options.sourcePath,
      options.point(tag.start),
      `Unclosed component \`${tag.name}\``,
      "An opening tag needs a matching closing tag",
      `add \`</${tag.name}>\` on its own line or self-close the opening tag`
    )
  );
};

const closeFrame = (
  options: StitchOptions,
  frames: Frame[],
  tag: MdfxTag
): void => {
  const match = frames.findLastIndex((frame) => frame.tag.name === tag.name);

  if (match === -1) {
    options.diagnostics.push(
      diagnostic(
        "UnmatchedTag",
        options.sourcePath,
        options.point(tag.start),
        `Unexpected closing tag \`${tag.name}\``,
        "There is no matching open component",
        `add an opening \`<${tag.name}>\` tag or remove the closing tag`
      )
    );

    return;
  }

  const [closed, ...unclosed] = frames.splice(match);

  for (const frame of unclosed) {
    unmatchedOpening(options, frame.tag);
  }

  if (closed?.component?.position) {
    closed.component.position.end = options.point(tag.end);
  }

  if (
    closed &&
    closed.children.length > 0 &&
    registered(options.registry, tag.name)?.children === "none"
  ) {
    options.diagnostics.push(
      diagnostic(
        "UnexpectedChildren",
        options.sourcePath,
        options.point(closed.tag.start),
        `Component \`${tag.name}\` has children`,
        "The registry declares this component childless",
        "move the Markdown outside the component"
      )
    );
  }
};

const matchingMarker = (
  node: RootContent,
  tags: ReadonlyMap<number, MdfxTag>
): MdfxTag | undefined =>
  node.type === "html" && node.value.trim() === marker
    ? tags.get(node.position?.start.offset ?? -1)
    : undefined;

const remapTree = (
  body: string,
  tags: readonly MdfxTag[],
  point: (offset: number) => Point
): Root => {
  const marked = rewrite(body, tags.map(markerEdit));
  const tree = parseMarkdown(marked.source);
  visit(tree, (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (start !== undefined && end !== undefined) {
      const leadingIndent =
        node.type === "html" && node.value.trim() === marker
          ? node.value.indexOf(marker)
          : 0;

      node.position = {
        end: point(marked.originalOffset(end)),
        start: point(marked.originalOffset(start + leadingIndent)),
      };
    }
  });

  return tree;
};

type NestedSlot = (component: MdfxComponent) => void;

const nestedSlots = (
  tree: Root,
  tags: readonly MdfxTag[],
  registry: MdfxRegistry
) => {
  const candidates = new Map(
    tags.flatMap<readonly [number, MdfxTag]>((tag) =>
      tag.spelling.endsWith("/>") &&
      registered(registry, tag.name)?.placement === "nested"
        ? [[tag.start, tag]]
        : []
    )
  );

  const slots = new Map<number, NestedSlot>();

  if (candidates.size === 0) {
    return slots;
  }

  visit(tree, (node) => {
    if (node.type !== "listItem" && node.type !== "blockquote") {
      return;
    }

    for (const [index, child] of node.children.entries()) {
      if (child.type !== "html" || child.position?.start.offset === undefined) {
        continue;
      }

      const value = child.value.trim();

      const start =
        child.position.start.offset +
        (value === marker
          ? 0
          : child.value.length - child.value.trimStart().length);

      const tag = candidates.get(start);

      if (tag && (value === marker || value === tag.spelling)) {
        slots.set(start, (component) => {
          node.children[index] = component;
        });
      }
    }
  });

  return slots;
};

const stitch = (tree: Root, options: StitchOptions): Root => {
  const tags = new Map(options.tags.map((tag) => [tag.start, tag]));
  const children: RootContent[] = [];
  const frames: Frame[] = [];

  for (const node of tree.children) {
    const tag = matchingMarker(node, tags);

    const parent = frames.at(-1)?.children ?? children;

    if (!tag) {
      parent.push(node);
      continue;
    }

    tags.delete(tag.start);

    if (!registered(options.registry, tag.name)) {
      continue;
    }

    if (tag.closing) {
      closeFrame(options, frames, tag);
      continue;
    }

    const component = options.components.get(tag.start);

    if (component) {
      parent.push(component);
    }

    if ((component?.data ?? readAttributes(tag))?.selfClosing === false) {
      frames.push({ children: component?.children ?? [], tag, component });
    }
  }

  for (const { tag } of frames) {
    unmatchedOpening(options, tag);
  }

  for (const tag of tags.values()) {
    if (registered(options.registry, tag.name)) {
      options.diagnostics.push(
        diagnostic(
          "InlineComponent",
          options.sourcePath,
          options.point(tag.start),
          `Component \`${tag.name}\` is inside a Markdown container`,
          "Components must be block-level in the document or immediately inside another component",
          "move it to its own unindented line outside the Markdown container"
        )
      );
    }
  }

  return { ...tree, children };
};

interface MdfxInspection {
  readonly diagnostics: readonly MdfxDiagnostic[];
  readonly document: MdfxDocument;
  readonly placeholders: readonly MdfxTag[];
}

export const inspectSource = (
  source: string,
  options: MdfxOptions
): MdfxInspection => {
  const {
    body,
    frontmatter,
    diagnostics: yamlDiagnostics,
  } = readFrontmatter(source, options.sourcePath);

  const { anchorMarkers, expressions, tags, isProse } = inspectSyntax(body);
  const isExpression = offsetIn(expressions);
  const point = sourcePosition(source);
  const diagnostics = [...yamlDiagnostics];
  const components = new Map<number, MdfxComponent>();
  const placeholders: MdfxTag[] = [];
  const blockTags = tags.filter((tag) => tag.ownLine && !tag.forbidden);
  const tree = remapTree(body, blockTags, point);
  const nested = nestedSlots(tree, tags, options.registry);

  for (const tag of tags) {
    const slot = nested.get(tag.start);

    const component = validateTag(
      tag,
      options,
      point,
      diagnostics,
      slot !== undefined
    );

    if (component) {
      if (slot) {
        slot(component);
      } else {
        components.set(tag.start, component);
      }
    }

    if (
      !tag.ownLine &&
      !tag.forbidden &&
      barePlaceholder(tag) &&
      isProse(tag.start) &&
      !registered(options.registry, tag.name) &&
      !isExpression(tag.start)
    ) {
      placeholders.push(tag);
    }
  }

  for (const expression of expressions) {
    diagnostics.push(
      diagnostic(
        "SvelteExpression",
        options.sourcePath,
        point(expression.start),
        "Svelte expression or block",
        "MDFX Markdown does not evaluate brace expressions",
        "wrap the literal in backticks or move the behavior into a registered component"
      )
    );
  }

  const root = stitch(tree, {
    components,
    diagnostics,
    point,
    registry: options.registry,
    sourcePath: options.sourcePath,
    tags: blockTags.filter((tag) => !nested.has(tag.start)),
  });

  diagnostics.push(
    ...applyAnchors(root, source, anchorMarkers, point, options.sourcePath),
    ...convertAlerts(root.children, source, options.sourcePath)
  );
  visit(root, (node) => {
    if (!node.position) {
      return;
    }

    const fields = renderedFields(node);

    for (const [field, value] of Object.entries(fields ?? {})) {
      if (/[{}]/u.test(value ?? "")) {
        diagnostics.push(
          diagnostic(
            "SvelteExpression",
            options.sourcePath,
            node.position.start,
            `Braces in Markdown \`${field}\``,
            "Link and image attributes must not contain Svelte expression delimiters",
            field === "url"
              ? "percent-encode braces in the URL"
              : "remove braces from the attribute text"
          )
        );
      }
    }
  });

  return {
    diagnostics: diagnostics.toSorted(
      (left, right) => left.line - right.line || left.column - right.column
    ),
    document: { frontmatter, root },
    placeholders,
  };
};

export const parseMdfx = (
  source: string,
  options: MdfxOptions
): Effect.Effect<MdfxDocument, MdfxDiagnostics> =>
  Effect.suspend(() => {
    const { diagnostics, document } = inspectSource(source, options);

    return diagnostics.length === 0
      ? Effect.succeed(document)
      : Effect.fail(new MdfxDiagnostics({ diagnostics }));
  });
