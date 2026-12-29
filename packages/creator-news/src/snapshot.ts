import { DateTime, Effect, Option, Schema } from "effect";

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

export const singleLine = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isPattern(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF]+$/u)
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
>()("InvalidSnapshot", { reason: Schema.Literals(["format", "source"]) }) {
  override get message() {
    return this.reason === "source"
      ? "A news item does not match an approved source."
      : "Expected a JSON array of five-field news items with UTC dates.";
  }
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(NewsItemSchema)),
  {
    onExcessProperty: "error",
  }
);

export interface Story {
  readonly item: NewsItem;
  readonly source: SourceRule;
  readonly headline: string;
  readonly kind: "Articles" | "Videos" | "Releases";
  readonly links: readonly NewsItem[];
}

const versionAtEnd = /(?:@|%40|\/|-)v?(?<version>\d+\.\d+\.\d+(?:-[\w.-]+)?)$/u;

const resolve = (row: NewsItem, rules: readonly SourceRule[]) => {
  const { hostname, pathname, search } = new URL(row.url);

  return rules.find(
    (rule) =>
      rule.creator === row.creator_slug &&
      rule.source === row.source &&
      rule.host === hostname &&
      rule.accepts(pathname + search)
  );
};

const newest = (a: NewsItem, b: NewsItem) =>
  b.published_at.localeCompare(a.published_at) ||
  a.url.localeCompare(b.url, "en");

const storyFor = (item: NewsItem, source: SourceRule): Story | undefined => {
  const base = { item, source, links: [item] };

  if (item.source === "github" || item.source === "npm") {
    const version = versionAtEnd.exec(item.url)?.groups?.version;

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
    const rows = decode(input);

    if (Option.isNone(rows)) {
      return yield* new InvalidSnapshot({ reason: "format" });
    }

    const stories = new Map<string, Story>();

    for (const row of rows.value.toSorted(newest)) {
      const rule = resolve(row, publication.sources);
      const story = rule && storyFor(row, rule);

      if (!story) {
        return yield* new InvalidSnapshot({ reason: "source" });
      }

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
