import { DateTime, Effect, Layer, Option } from "effect";

import { NotFound, RateLimited, Unauthorized } from "./failures.js";
import { XReader, XSearch, XWriter } from "./ports.js";
import type { Post, ThreadBatch, User, Window } from "./schemas.js";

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
  created_at: "2024-12-25T00:00:00Z",
  public_metrics: {
    retweet_count: 0,
    reply_count: 0,
    like_count: 0,
    quote_count: 0,
  },
  referenced_tweets: [{ type: "replied_to", id: "101" }],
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
  posts = [fakePost, quote, reply],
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
