import * as Schema from "effect/Schema";

import { PlainText } from "../PlainText.ts";

export const ItemKind = Schema.Literals([
  "repo",
  "post",
  "video",
  "news",
  "project",
  "person",
  "page",
]);

export const SuggestionKind = Schema.Literals([
  "news",
  "project",
  "person",
  "lore",
  "video",
]);

export const suggestionItemKind = {
  news: "news",
  project: "project",
  person: "person",
  lore: "page",
  video: "video",
} as const satisfies Record<typeof SuggestionKind.Type, typeof ItemKind.Type>;

export const maximumSuggestionSources = 5;

export const maximumSuggestionReason = 500;

export const maximumSuggestionSourceLength = 2048;

export const SuggestionRoute = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^\/[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/u)
);

export const SuggestionDetail = Schema.Struct({
  kind: SuggestionKind,
  reason: PlainText(
    maximumSuggestionReason,
    "A suggestion reason is plain text without control or text-direction characters."
  ),
  sources: Schema.Array(
    Schema.NonEmptyString.check(
      Schema.isMaxLength(maximumSuggestionSourceLength)
    )
  ).check(Schema.isMinLength(1), Schema.isMaxLength(maximumSuggestionSources)),
  route: Schema.optionalKey(SuggestionRoute),
});

export const suggestionSource = (kind: typeof SuggestionKind.Type) =>
  `suggestion:${kind}`;

export const Metrics = Schema.Struct({
  stars: Schema.optionalKey(Schema.Natural),
  views: Schema.optionalKey(Schema.Natural),
  likes: Schema.optionalKey(Schema.Natural),
  pushedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
});

export const Sighting = Schema.Struct({
  kind: ItemKind,
  source: Schema.NonEmptyString,
  observedAt: Schema.DateTimeUtcFromString,
  author: Schema.optional(Schema.NonEmptyString),
  metrics: Metrics,
});

export const SuggestedSighting = Schema.Struct({
  ...Sighting.fields,
  suggestion: Schema.optionalKey(SuggestionDetail),
});
