import { ContentKind } from "@rat-stack/core/contracts";
import { Effect, Schema } from "effect";

export class SearchKindRefused extends Schema.TaggedError<
  SearchKindRefused,
  { readonly brand: unique symbol }
>()("SearchKindRefused", {
  message: Schema.String,
}) {}

const isContentKind = Schema.is(ContentKind);

const kindList = ContentKind.literals.map((kind) => `\`${kind}\``).join(", ");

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
  const unknown = kinds.find((kind) => !isContentKind(kind));

  if (unknown !== undefined) {
    return yield* new SearchKindRefused({
      message: `Search kind \`${unknown.replaceAll("`", "")}\` is not a content kind. Search filters by one of ${kindList}. Fix: send \`/search?q=<words>&kind=person\` with one of those kinds.`,
    });
  }

  const [kind, ...extra] = kinds.filter(isContentKind);

  if (extra.length > 0) {
    return yield* new SearchKindRefused({
      message: `Search takes one kind, not ${kinds.length}. The search capability filters by a single kind, like \`POST /api/search\`. Fix: send one request per kind, such as \`/search?q=<words>&kind=${kind}\`.`,
    });
  }

  return kind;
});
