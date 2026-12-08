import * as Schema from "effect/Schema";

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

const isUnsafeReasonCode = (code: number) =>
  code <= 0x08 ||
  (code >= 0x0b && code <= 0x1f) ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x06_1c ||
  code === 0x20_0e ||
  code === 0x20_0f ||
  (code >= 0x20_2a && code <= 0x20_2e) ||
  (code >= 0x20_66 && code <= 0x20_69);

const hasUnsafeReasonCharacter = (value: string) => {
  for (const character of value) {
    if (isUnsafeReasonCode(character.codePointAt(0) ?? 0)) {
      return true;
    }
  }

  return false;
};

export const SuggestionRoute = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^\/[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/u)
);

export const SuggestionDetail = Schema.Struct({
  kind: SuggestionKind,
  reason: Schema.NonEmptyString.check(
    Schema.isMaxLength(maximumSuggestionReason),
    Schema.makeFilter((value) =>
      hasUnsafeReasonCharacter(value)
        ? "A suggestion reason is plain text without control or text-direction characters."
        : undefined
    )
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
