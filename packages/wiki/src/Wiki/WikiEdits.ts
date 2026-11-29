import { Effect, Match } from "effect";

import {
  PageOrRevisionNotFound,
  WikiValidationRejected,
} from "./Rejections.rejection.ts";
import { emptyHead } from "./WikiValues.ts";
import type {
  AuthoredRedirect,
  RevisionDelta,
  WikiChanges,
  WikiHead,
  WikiSource,
  WikiState,
} from "./WikiValues.ts";

const pageMissing = (route: string) =>
  new PageOrRevisionNotFound({ kind: "page", value: route });

const redirectMissing = (route: string) =>
  new PageOrRevisionNotFound({ kind: "redirect", value: route });

const editConflict = () =>
  new WikiValidationRejected({
    diagnostics: [
      {
        file: "wiki batch",
        line: 1,
        severity: "error",
        what: "More than one edit owns a route in this batch, or a rename would overwrite a page.",
        why: "A batch must describe one unambiguous state for every affected route.",
        fix: "edit each route once, and rename to an unused route.",
      },
    ],
  });

export const applyChanges = Effect.fn("applyWikiChanges")(
  function* applyChanges(
    head: typeof WikiHead.Type,
    changes: typeof WikiChanges.Type
  ) {
    const pages = new Map(Object.entries(head.pages));
    const redirects = new Map(Object.entries(head.redirects));
    const edited = new Set<string>();

    const reserve = (kind: string, ...routes: string[]) => {
      for (const route of routes) {
        const key = `${kind}:${route}`;

        if (edited.has(key)) {
          return false;
        }

        edited.add(key);
      }

      return true;
    };

    for (const change of changes) {
      const rejection = Match.value(change).pipe(
        Match.tagsExhaustive({
          UpsertPage: ({ route, text, sourcePath }) => {
            if (!reserve("page", route)) {
              return editConflict();
            }

            pages.set(route, { sourcePath, text });

            return null;
          },
          RenamePage: ({ from, to, sourcePath }) => {
            const source = pages.get(from);

            if (source === undefined) {
              return pageMissing(from);
            }

            if (!reserve("page", from, to) || pages.has(to)) {
              return editConflict();
            }

            pages.delete(from);
            pages.set(to, { text: source.text, sourcePath });

            return null;
          },
          DeletePage: ({ route }) => {
            if (!reserve("page", route)) {
              return editConflict();
            }

            return pages.delete(route) ? null : pageMissing(route);
          },
          PutRedirect: ({ route, destination, sourcePath, line }) => {
            if (!reserve("redirect", route)) {
              return editConflict();
            }

            redirects.set(route, { destination, sourcePath, line });

            return null;
          },
          DeleteRedirect: ({ route }) => {
            if (!reserve("redirect", route)) {
              return editConflict();
            }

            return redirects.delete(route) ? null : redirectMissing(route);
          },
        })
      );

      if (rejection !== null) {
        return yield* rejection;
      }
    }

    return {
      revision: head.revision + 1,
      pages: Object.fromEntries(pages),
      redirects: Object.fromEntries(redirects),
    };
  }
);

const deltaOf = <A>(
  before: Readonly<Record<string, A>>,
  after: Readonly<Record<string, A>>,
  equal: (left: A, right: A) => boolean
) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(
    (route) => {
      const prior = Object.hasOwn(before, route) ? before[route] : undefined;
      const value = Object.hasOwn(after, route) ? after[route] : undefined;

      return prior !== undefined && value !== undefined && equal(prior, value)
        ? []
        : [{ route, value: value ?? null }];
    }
  );

const samePage = (a: typeof WikiSource.Type, b: typeof WikiSource.Type) =>
  a.sourcePath === b.sourcePath && a.text === b.text;

const sameRedirect = (
  a: typeof AuthoredRedirect.Type,
  b: typeof AuthoredRedirect.Type
) =>
  a.sourcePath === b.sourcePath &&
  a.destination === b.destination &&
  a.line === b.line;

export const revisionDelta = (
  before: typeof WikiHead.Type,
  after: typeof WikiHead.Type,
  restoredRevision: number | null
): typeof RevisionDelta.Type => ({
  revision: after.revision,
  restoredRevision,
  pages: deltaOf(before.pages, after.pages, samePage),
  redirects: deltaOf(before.redirects, after.redirects, sameRedirect),
});

const foldEntries = <A>(
  prior: Readonly<Record<string, A>>,
  changes: readonly { readonly route: string; readonly value: A | null }[]
) => {
  const next = new Map(Object.entries(prior));

  for (const { route, value } of changes) {
    if (value === null) {
      next.delete(route);
    } else {
      next.set(route, value);
    }
  }

  return Object.fromEntries(next);
};

export const applyRevision = (
  head: typeof WikiHead.Type,
  delta: typeof RevisionDelta.Type
): typeof WikiHead.Type => ({
  revision: delta.revision,
  pages: foldEntries(head.pages, delta.pages),
  redirects: foldEntries(head.redirects, delta.redirects),
});

export const readRevision = (
  state: typeof WikiState.Type,
  revision: number
): typeof WikiHead.Type | undefined => {
  if (revision > state.head.revision) {
    return undefined;
  }

  let restored = emptyHead();

  for (const delta of state.history.slice(0, revision)) {
    restored = applyRevision(restored, delta);
  }

  return restored;
};
