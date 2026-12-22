import { DateTime, Effect, Layer, Option } from "effect";

import { NotFound, RateLimited, Unauthorized } from "./failures.js";
import { XReader, XSearch, XWriter } from "./ports.js";
import type { Post, ThreadBatch, TrendsRead, User, Window } from "./schemas.js";

export const fakeNow = 1_735_689_600_000;

export const fakeUser: typeof User.Type = {
  id: "11",
  username: "synthetic",
  name: "Synthetic Profile",
  description: "A fixture account.",
};

export const fakePost: typeof Post.Type = {
  id: "101",
  author_id: "11",
  text: "Synthetic bulletin",
  textComplete: true,
  created_at: "2024-12-31T00:00:00Z",
  public_metrics: {
    retweet_count: 2,
    reply_count: 1,
    like_count: 5,
    quote_count: 1,
  },
  entities: { urls: [{ expanded_url: "https://example.test/bulletin" }] },
};

const quote: typeof Post.Type = {
  ...fakePost,
  id: "102",
  author_id: "22",
  text: "Synthetic mention",
  referenced_tweets: [{ type: "quoted", id: "101" }],
};

const reply: typeof Post.Type = {
  id: "103",
  author_id: "22",
  text: "Synthetic reply",
  textComplete: true,
  created_at: "2024-12-25T00:00:00Z",
  public_metrics: {
    retweet_count: 0,
    reply_count: 0,
    like_count: 0,
    quote_count: 0,
  },
  referenced_tweets: [{ type: "replied_to", id: "101" }],
};

const longPostOpening =
  "The synthetic trail crew walked the ridge at daybreak, counted the blue markers, and wrote down where the path bent. At the bridge they stopped to compare the field notes with the map, then checked the crossing from both banks. These are sample observations for a fictional park trail.";

const longPost: typeof Post.Type = {
  ...fakePost,
  id: "104",
  text: `${longPostOpening} Past the bridge, the trail rejoins the old road at the third marker.`,
  created_at: "2024-12-01T00:00:00Z",
};

const openingOnly: typeof Post.Type = {
  ...longPost,
  id: "105",
  text: longPostOpening,
  textComplete: false,
};

const worldwideTrends: typeof TrendsRead.Type = {
  topics: [
    { topic: "World trail day", postCount: 42 },
    { topic: "#SampleSky" },
  ],
};

const localTrends: typeof TrendsRead.Type = {
  topics: [{ topic: "Model trains", postCount: 0 }],
};

interface FakeOptions {
  readonly users?: readonly (typeof User.Type)[];
  readonly posts?: readonly (typeof Post.Type)[];
  readonly summary?: string;
}

const refuseWrite = Effect.fnUntraced(function* refuseWrite() {
  return yield* new Unauthorized();
});

const postedWithin = (
  post: typeof Post.Type,
  { since, until }: typeof Window.Type
) =>
  Option.match(DateTime.make(post.created_at), {
    onNone: () => false,
    onSome: (date) => {
      const instant = DateTime.toEpochMillis(date);

      return since <= instant && instant < until;
    },
  });

export const makeFakeX = ({
  users = [fakeUser],
  posts = [fakePost, quote, reply, longPost, openingOnly],
  summary = "A synthetic bulletin and its direct responses.",
}: FakeOptions = {}) => {
  const batch = (
    window: typeof Window.Type,
    scanLimit: number,
    keep: (post: typeof Post.Type) => boolean
  ) => {
    const matching = posts.filter(
      (post) => postedWithin(post, window) && keep(post)
    );

    return {
      data: matching.slice(0, scanLimit),
      hasMore: matching.length > scanLimit,
    };
  };

  const reader = XReader.of({
    user: Effect.fnUntraced(function* findUser(handle) {
      const user = users.find(
        ({ username }) => username.toLowerCase() === handle.toLowerCase()
      );

      return user ?? (yield* new NotFound());
    }),
    posts: Effect.fnUntraced(function* userPosts({
      userId,
      window,
      scanLimit,
    }) {
      return yield* Effect.succeed(
        batch(window, scanLimit, ({ author_id }) => author_id === userId)
      );
    }),
    post: Effect.fnUntraced(function* findPost(id) {
      const post = posts.find((candidate) => candidate.id === id);

      return post ?? (yield* new NotFound());
    }),
    reception: Effect.fnUntraced(function* reception({ window, scanLimit }) {
      return yield* Effect.succeed(batch(window, scanLimit, () => true));
    }),
    search: Effect.fnUntraced(function* search({ query, window, scanLimit }) {
      if (query === "synthetic-rate-limit") {
        return yield* new RateLimited({ resetAt: fakeNow + 60_000 });
      }

      return batch(window, scanLimit, ({ text }) =>
        text.toLowerCase().includes(query.toLowerCase())
      );
    }),
    trends: Effect.fnUntraced(function* trends({ location }) {
      if (location === "worldwide") {
        return worldwideTrends;
      }

      return location === 123 ? localTrends : yield* new NotFound();
    }),
  });

  const search = XSearch.of({
    search: reader.search,
    thread: Effect.fnUntraced(function* thread({
      id,
      window,
      scanLimit,
    }): Effect.fn.Return<typeof ThreadBatch.Type, NotFound> {
      if (!posts.some((post) => post.id === id)) {
        return yield* new NotFound();
      }

      return {
        summary,
        ...batch(
          window,
          scanLimit,
          (post) =>
            post.id === id ||
            (post.referenced_tweets ?? []).some((ref) => ref.id === id)
        ),
      };
    }),
  });

  const writer = XWriter.of({
    mediaUpload: refuseWrite,
    mediaMetadata: refuseWrite,
    post: refuseWrite,
    reply: refuseWrite,
    like: refuseWrite,
    follow: refuseWrite,
    dm: refuseWrite,
    articleDraft: refuseWrite,
    articlePublish: refuseWrite,
  });

  return {
    reader,
    search,
    writer,
    layer: Layer.mergeAll(
      Layer.succeed(XReader, reader),
      Layer.succeed(XSearch, search),
      Layer.succeed(XWriter, writer)
    ),
  };
};
