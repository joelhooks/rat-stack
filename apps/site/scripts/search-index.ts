// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build-only search digests use the same SHA-256 implementation as the content build.
import { createHash } from "node:crypto";

import type { ContentResource, IndexedEntryData } from "../src/content-data.ts";
import { indexedBodyText } from "../src/page-chrome.ts";
import { reasonFor, reviewFor } from "./garden.ts";

export const journalRoute = "/log";

export const journalCopyRoute = "/log.md";

export const rootedPath = (path: string): `/${string}` =>
  `/${path.startsWith("/") ? path.slice(1) : path}`;

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export const indexedResources = (resources: readonly ContentResource[]) =>
  resources.flatMap(({ bodyMarkdown: _bodyMarkdown, ...resource }) => {
    if (resource.routePath === journalCopyRoute) {
      return [];
    }

    const review = reviewFor(resource.routePath);

    const page = {
      ...resource,
      text:
        resource.routePath === journalRoute
          ? `# ${resource.title}\n\n${resource.description}\n`
          : indexedBodyText(resource.text),
    };

    if (review === undefined) {
      return [page];
    }

    return [
      {
        ...page,
        review: {
          question: review.question,
          answer: reasonFor(review.standing),
        },
      },
    ];
  });

interface EntryInput {
  readonly description: string;
  readonly id: string;
  readonly kind: IndexedEntryData["kind"];
  readonly name: string;
  readonly routePath: `/${string}`;
  readonly sourcePath: string;
  readonly text: string;
  readonly title: string;
}

export const indexedEntry = (input: EntryInput): IndexedEntryData => {
  const text = indexedBodyText(input.text);

  return { ...input, digest: digest(text), text };
};

const slugOf = (value: string) =>
  value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

export const glossaryEntry = (
  term: {
    readonly routePath: string;
    readonly summary: string;
    readonly term: string;
  },
  sourcePath: string
) =>
  indexedEntry({
    description: term.summary,
    id: `ratstack://glossary/${slugOf(term.term)}`,
    kind: "term",
    name: slugOf(term.term),
    routePath: rootedPath(term.routePath),
    sourcePath,
    text: `# ${term.term}\n\n${term.summary}\n\nGlossary term. Taught at [${term.routePath}](${term.routePath}); every term is on [the glossary](/glossary).\n`,
    title: term.term,
  });

export const pinnedPackageNames = (
  workspaces: readonly {
    readonly dependencies: readonly { readonly name: string }[];
  }[],
  count: number
) => {
  const tally = new Map<string, number>();

  for (const workspace of workspaces) {
    for (const dependency of workspace.dependencies) {
      tally.set(dependency.name, (tally.get(dependency.name) ?? 0) + 1);
    }
  }

  return [...tally.entries()]
    .toSorted(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0])
    )
    .slice(0, count)
    .map(([name]) => name);
};
