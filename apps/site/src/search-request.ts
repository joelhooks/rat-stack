import { ContentKind } from "@rat-stack/core/contracts";
import { Array as Arr, Effect, Option, Schema } from "effect";

import { SeveralSearchKinds } from "./several-search-kinds.js";
import { UnknownSearchKind } from "./unknown-search-kind.js";

const isContentKind = Schema.is(ContentKind);

const searchPaths = new Set(["/search", "/search.md"]);

const searchParam = (url: URL, name: string) =>
  searchPaths.has(url.pathname) ? url.searchParams.getAll(name) : [];

export const searchQueryOf = (url: URL) =>
  (searchParam(url, "q").at(0) ?? searchParam(url, "query").at(0) ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim();

const requestedKinds = (url: URL) => [
  ...new Set(
    searchParam(url, "kind")
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter((value) => value !== "")
  ),
];

export const hasSearchInput = (url: URL) =>
  searchQueryOf(url) !== "" || requestedKinds(url).length > 0;

export const searchKindOf = Effect.fn("searchKindOf")(function* searchKindOf(
  url: URL
) {
  const kinds = requestedKinds(url);
  const unknown = Arr.findFirst(kinds, (kind) => !isContentKind(kind));

  if (Option.isSome(unknown)) {
    return yield* new UnknownSearchKind({ kind: unknown.value });
  }

  const valid = kinds.filter(isContentKind);

  if (Arr.isArrayNonEmpty(valid) && valid.length > 1) {
    return yield* new SeveralSearchKinds({ kinds: valid });
  }

  return Arr.head(valid);
});
