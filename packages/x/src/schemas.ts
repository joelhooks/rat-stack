import { Schema } from "effect";

export const ScanLimit = 100;

export const EpochMillis = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })
);

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const XId = Schema.String.check(Schema.isPattern(/^\d{1,20}$/u));

export const Handle = Schema.String.check(
  Schema.isPattern(/^[a-z0-9_]{1,15}$/iu)
);

export const Text = Schema.String.check(Schema.isMaxLength(32_768));

export const Query = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024)
);

export const Window = Schema.Struct({ since: EpochMillis, until: EpochMillis });

export const Domain = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu
  )
);

export const User = Schema.Struct({
  id: XId,
  username: Handle,
  name: Text,
  description: Schema.optionalKey(Text),
  verified: Schema.optionalKey(Schema.Boolean),
  public_metrics: Schema.optionalKey(
    Schema.Struct({
      followers_count: Count,
      following_count: Count,
      tweet_count: Count,
      listed_count: Count,
    })
  ),
});

export const Post = Schema.Struct({
  id: XId,
  author_id: XId,
  text: Schema.String.check(Schema.isMaxLength(50_000)),
  textComplete: Schema.Boolean,
  created_at: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u)
  ),
  public_metrics: Schema.Struct({
    retweet_count: Count,
    reply_count: Count,
    like_count: Count,
    quote_count: Count,
    bookmark_count: Schema.optionalKey(Count),
    impression_count: Schema.optionalKey(Count),
  }),
  entities: Schema.optionalKey(
    Schema.Struct({
      urls: Schema.Array(Schema.Struct({ expanded_url: Text })).check(
        Schema.isMaxLength(100)
      ),
    })
  ),
  referenced_tweets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.Literals(["retweeted", "quoted", "replied_to"]),
        id: XId,
      })
    ).check(Schema.isMaxLength(3))
  ),
});

export const PostBatch = Schema.Struct({
  data: Schema.Array(Post).check(Schema.isMaxLength(ScanLimit)),
  hasMore: Schema.Boolean,
});

export const ThreadBatch = Schema.Struct({
  summary: Text,
  ...PostBatch.fields,
});

const take = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ScanLimit }))
);

export const TrendLocation = Schema.Union([
  Schema.Literal("worldwide"),
  Schema.Int.check(Schema.isGreaterThan(0)),
]);

export const TrendsInput = Schema.Struct({ location: TrendLocation });

export const Trend = Schema.Struct({
  topic: Text,
  postCount: Schema.optionalKey(Count),
});

export const TrendsRead = Schema.Struct({
  topics: Schema.Array(Trend).check(Schema.isMaxLength(ScanLimit)),
});

export const UserInput = Schema.Struct({ handle: Handle });

export const PostInput = Schema.Struct({ id: XId });

export const PostsInput = Schema.Struct({
  userId: XId,
  since: EpochMillis,
  limit: take,
  regex: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});

export const ReceptionInput = Schema.Struct({
  id: XId,
  domain: Domain,
  since: EpochMillis,
  limit: take,
});

export const SearchInput = Schema.Struct({
  query: Query,
  since: EpochMillis,
  limit: take,
});

export const ThreadInput = Schema.Struct({
  id: XId,
  since: EpochMillis,
  limit: take,
});

const coverage = {
  scanned: Count,
  truncated: Schema.Boolean,
  window: Schema.NullOr(Window),
};

const windowCoverage = { ...coverage, window: Window };

export const UserRead = Schema.Struct({ ...coverage, user: User });

export const PostRead = Schema.Struct({ ...coverage, post: Post });

export const PostsRead = Schema.Struct({
  ...windowCoverage,
  posts: Schema.Array(Post),
});

export const ReceptionKind = Schema.Literals(["reply", "quote", "domainLink"]);

export const ReceptionRead = Schema.Struct({
  ...windowCoverage,
  posts: Schema.Array(
    Schema.Struct({
      post: Post,
      kinds: Schema.NonEmptyArray(ReceptionKind),
    })
  ),
});

export const ThreadRead = Schema.Struct({ ...PostsRead.fields, summary: Text });
