import { DateTime, Effect, Option, Schema } from "effect";

import {
  explain,
  inputFields,
  inputProblem,
  rules,
  strictInput,
} from "./input.js";
import type { NewsCard } from "./share.js";

const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u),
  Schema.makeFilter((value) =>
    Option.exists(
      DateTime.make(value),
      (time) => DateTime.formatIso(time) === value
    )
  )
);

const joinedEmoji =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?\u200D(?=\p{Extended_Pictographic})/gu;

const controls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF]/u;

export const singleLine = Schema.NonEmptyString.check(
  Schema.isTrimmed({ message: rules.line }),
  Schema.makeFilter(
    (text) => !controls.test(text.replaceAll(joinedEmoji, "")),
    { message: rules.line }
  )
);

export const publicLink = (value: string) => {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return (
    url.protocol === "https:" &&
    url.href === value &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/u.test(url.hostname) &&
    !/(?:^|\.)(?:localhost|internal|local|ts\.net|x\.com|twitter\.com)$/u.test(
      url.hostname
    )
  );
};

export const NewsItemSchema = Schema.Struct({
  creator_slug: Schema.String.check(Schema.isPattern(/^[a-z][a-z\d-]{0,62}$/u)),
  published_at: timestamp,
  source: Schema.Literals(["blog", "youtube", "github", "npm"]),
  title: singleLine.check(Schema.isMaxLength(220)),
  url: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.makeFilter(publicLink)
  ),
});

export type NewsItem = typeof NewsItemSchema.Type;

export interface SourceRule {
  readonly creator: string;
  readonly author?: string;
  readonly host: string;
  readonly source: NewsItem["source"];
  readonly accepts: (pathAndQuery: string) => boolean;
  readonly project?: string;
  readonly sample?: "release" | "tag";
}

export interface Publication {
  readonly name: string;
  readonly card?: NewsCard;
  readonly editor?: string;
  readonly feedId: string;
  readonly updated: string;
  readonly sources: readonly SourceRule[];
}

export class InvalidSnapshot extends Schema.TaggedError<
  InvalidSnapshot,
  { readonly brand: unique symbol }
>()("InvalidSnapshot", {
  reason: Schema.Literals(["format", "source"]),
  ...inputFields,
}) {
  override get message() {
    return explain("Snapshot", this);
  }
}

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(NewsItemSchema)),
  strictInput
);

export interface Story {
  readonly item: NewsItem;
  readonly source: SourceRule;
  readonly headline: string;
  readonly kind: "Articles" | "Videos" | "Releases";
  readonly links: readonly NewsItem[];
}

const versionAtEnd =
  /(?:@|%40|\/|-)v?(?<version>\d+\.\d+(?:\.\d+)?(?:-[\w-]+(?:\.[\w-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?)$/u;

const newest = (a: NewsItem, b: NewsItem) =>
  b.published_at.localeCompare(a.published_at) ||
  a.url.localeCompare(b.url, "en");

const storyFor = (
  item: NewsItem,
  source: SourceRule,
  path: string
): Story | undefined => {
  const base = { item, source, links: [item] };

  if (item.source === "github" || item.source === "npm") {
    const version = versionAtEnd.exec(path.replaceAll(/%2B/giu, "+"))?.groups
      ?.version;

    if (source.project === undefined || version === undefined) {
      return undefined;
    }

    return {
      ...base,
      kind: "Releases",
      headline: `${source.project} ${version}`,
    };
  }

  return {
    ...base,
    kind: item.source === "youtube" ? "Videos" : "Articles",
    headline: item.title,
  };
};

export const readStories = Effect.fn("CreatorNews.readStories")(
  function* readStories(input: string, publication: Publication) {
    const rows = yield* decode(input).pipe(
      Effect.mapError(
        (error) =>
          new InvalidSnapshot({ reason: "format", ...inputProblem(error) })
      )
    );

    const approved: Story[] = [];

    for (const [index, row] of rows.entries()) {
      const { hostname, pathname, search } = new URL(row.url);

      const creator = publication.sources.filter(
        (rule) => rule.creator === row.creator_slug
      );

      if (creator.length === 0) {
        return yield* new InvalidSnapshot({
          reason: "source",
          row: index + 1,
          field: "creator_slug",
          rule: "Choose an approved creator.",
        });
      }

      const sources = creator.filter((rule) => rule.source === row.source);

      const source = sources.find(
        (rule) => rule.host === hostname && rule.accepts(pathname + search)
      );

      if (!source) {
        return yield* new InvalidSnapshot({
          reason: "source",
          row: index + 1,
          field: sources.length === 0 ? "source" : "url",
          rule:
            sources.length === 0
              ? "Choose an approved source for this creator."
              : "Use an approved host and path with its approved query.",
        });
      }

      const story = storyFor(row, source, pathname);

      if (!story) {
        return yield* new InvalidSnapshot({
          reason: "source",
          row: index + 1,
          field: "url",
          rule: "Name the project in its source rule and end the release path with a version such as v2.0 or 1.2.3+7.",
        });
      }

      approved.push(story);
    }

    const stories = new Map<string, Story>();

    for (const story of approved.toSorted((a, b) => newest(a.item, b.item))) {
      const row = story.item;

      const key =
        story.kind === "Releases"
          ? `${row.creator_slug}/${story.headline}`
          : row.url;

      const existing = stories.get(key);

      if (existing === undefined) {
        stories.set(key, story);
      } else if (!existing.links.some((link) => link.url === row.url)) {
        stories.set(key, { ...existing, links: [...existing.links, row] });
      }
    }

    return [...stories.values()];
  }
);
