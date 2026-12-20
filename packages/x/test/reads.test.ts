import { expect, it } from "@effect/vitest";
import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";

import { XAudit } from "../src/audit.js";
import { runXReadVectors, XReadVectors } from "../src/conformance.js";
import { OutsideWindow } from "../src/failures.js";
import { fakeNow, fakePost, makeFakeX } from "../src/fake.js";
import { XReader } from "../src/ports.js";
import {
  RecentSpanMillis,
  xPost,
  xPosts,
  xReception,
  xSearch,
  xThread,
  xUser,
} from "../src/reads.js";
import type { Post } from "../src/schemas.js";
import { XSessions } from "../src/session.js";
import vectors from "../vectors/read.v1.json" with { type: "json" };

const caller = "fixture-reader";

const since = fakeNow - RecentSpanMillis;

const runtime = () =>
  Layer.mergeAll(
    Layer.succeed(XSessions, {
      find: Effect.fnUntraced(function* find() {
        return yield* Effect.succeedSome({
          principalClass: "shitrat-session",
          principal: caller,
        });
      }),
    }),
    Layer.succeed(XAudit, {
      record: Effect.fnUntraced(function* discard() {
        yield* Effect.void;
      }),
    })
  );

const link = (id: string, author: string, url: string): typeof Post.Type => ({
  ...fakePost,
  id,
  author_id: author,
  entities: { urls: [{ expanded_url: url }] },
});

const natural = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const decode = Schema.decodeUnknownSync(XReadVectors);

it.effect(
  "runs the published host conformance suite against the deterministic fake",
  () =>
    Effect.gen(function* conformance() {
      const result = yield* runXReadVectors(decode(vectors), () =>
        Effect.succeed(makeFakeX())
      );

      expect(result.filter(({ passed }) => !passed)).toEqual([]);
    })
);

it.effect.prop(
  "a page is truncated iff a cap omitted data, including a provider scan cap",
  {
    count: natural(0, 110),
    limit: natural(1, 100),
  },
  ({ count, limit }) =>
    Effect.gen(function* truncation() {
      yield* TestClock.setTime(fakeNow);

      const posts = Array.from({ length: count }, (_, index) => ({
        ...fakePost,
        id: String(index + 1),
        text: index % 2 === 0 ? "match" : "skip",
      }));

      const fake = makeFakeX({ posts });

      const value = yield* xPosts({
        userId: "11",
        since,
        limit,
        regex: "^match$",
      }).pipe(
        Effect.provideService(CurrentCaller, caller),
        Effect.provide(Layer.merge(runtime(), fake.layer))
      );

      const scanned = Math.min(100, count);

      const eligible = Array.from(
        { length: Math.ceil(scanned / 2) },
        (_, index) => String(index * 2 + 1)
      );

      expect(value.posts.map(({ id }) => id)).toEqual(eligible.slice(0, limit));
      expect(value.scanned).toBe(scanned);
      expect(value.truncated).toBe(count > 100 || eligible.length > limit);
    })
);

it.effect.prop(
  "out-of-window starts cannot be served as zero results or hit the provider",
  {
    distance: natural(1, 100_000),
    after: Schema.Boolean,
  },
  ({ distance, after }) =>
    Effect.gen(function* checkWindow() {
      yield* TestClock.setTime(fakeNow);

      const start = after ? fakeNow + distance - 1 : since - distance;
      const fake = makeFakeX({ posts: [] });
      const layer = Layer.merge(runtime(), fake.layer);

      const provider = XReader.of({
        ...fake.reader,
        search: Effect.fnUntraced(function* fail() {
          return yield* Effect.die("OutsideWindow must not call the provider");
        }),
      });

      const proof = Effect.gen(function* failures() {
        for (const action of [
          Effect.flip(xSearch({ query: "synthetic", since: start })),
          Effect.flip(
            xReception({ id: "101", domain: "example.test", since: start })
          ),
          Effect.flip(xThread({ id: "101", since: start })),
        ]) {
          const failure = yield* action;

          expect(failure).toEqual(
            new OutsideWindow({ earliest: since, until: fakeNow })
          );
        }
      });

      yield* proof.pipe(
        Effect.provideService(CurrentCaller, caller),
        Effect.provideService(XReader, provider),
        Effect.provide(layer)
      );
    })
);

it.effect(
  "rejects a display-name match, returns metrics and handles unsupported regex and absent posts",
  () =>
    Effect.gen(function* lookups() {
      yield* TestClock.setTime(fakeNow);

      const fake = makeFakeX({
        users: [{ name: "synthetic", username: "fixture", id: "55" }],
      });

      const reader = XReader.of({
        ...fake.reader,
        user: Effect.fnUntraced(function* user() {
          return yield* fake.reader.user("fixture");
        }),
      });

      const read = Effect.gen(function* verify() {
        expect(
          yield* Effect.flip(xUser({ handle: "synthetic" }))
        ).toHaveProperty("_tag", "NotFound");
        const found = yield* xPost({ id: "101" });
        expect(found.post.public_metrics).toEqual({
          retweet_count: 2,
          reply_count: 1,
          like_count: 5,
          quote_count: 1,
        });
        expect(yield* Effect.flip(xPost({ id: "999" }))).toHaveProperty(
          "_tag",
          "NotFound"
        );
        expect(
          yield* Effect.flip(xPosts({ userId: "11", since, regex: "(?<=x)y" }))
        ).toHaveProperty("_tag", "InvalidRegex");
      });

      yield* read.pipe(
        Effect.provideService(CurrentCaller, caller),
        Effect.provideService(XReader, reader),
        Effect.provide(Layer.merge(runtime(), fake.layer))
      );
    })
);

it.effect("the fake refuses all reserved write operations", () =>
  Effect.gen(function* refuseWrites() {
    const { writer } = makeFakeX();
    const request = { text: "synthetic" };

    const replies = yield* Effect.all([
      Effect.flip(writer.post(request)),
      Effect.flip(writer.reply({ ...request, postId: "101" })),
      Effect.flip(writer.like({ postId: "101" })),
      Effect.flip(writer.follow({ userId: "11" })),
      Effect.flip(writer.dm({ ...request, userId: "11" })),
      Effect.flip(writer.articleDraft({ title: "Fixture", body: "Synthetic" })),
      Effect.flip(writer.articlePublish({ draftId: "fixture-draft" })),
    ]);

    expect(replies.map(({ _tag }) => _tag)).toEqual(
      Array.from({ length: 7 }, () => "Unauthorized")
    );
  })
);

it.effect(
  "distinguishes other authors' links from domain lookalikes and the author's own links",
  () =>
    Effect.gen(function* reception() {
      yield* TestClock.setTime(fakeNow);

      const fake = makeFakeX({
        posts: [
          fakePost,
          link("201", "22", "https://sub.example.test/path"),
          link("202", "22", "https://example.test.other.test/path"),
          link("203", "11", "https://example.test/self"),
          link("204", "22", "https://other.test/example.test"),
          link("205", "22", "ftp://example.test/path"),
        ],
      });

      const value = yield* xReception({
        id: "101",
        domain: "EXAMPLE.TEST",
        since,
      }).pipe(
        Effect.provideService(CurrentCaller, caller),
        Effect.provide(Layer.merge(runtime(), fake.layer))
      );

      expect(value.posts.map(({ post, kinds }) => [post.id, kinds])).toEqual([
        ["201", ["domainLink"]],
      ]);
    })
);
