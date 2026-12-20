import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import { Clock, Effect, Match, Result, Schema } from "effect";

import { XAudit } from "./audit.js";
import { ReadFailure } from "./failures.js";
import { XReader, XSearch } from "./ports.js";
import type { XReaderService, XSearchService } from "./ports.js";
import { xPost, xPosts, xReception, xSearch, xThread, xUser } from "./reads.js";
import {
  Count,
  EpochMillis,
  PostInput,
  PostsInput,
  ReceptionInput,
  ReceptionKind,
  SearchInput,
  ThreadInput,
  UserInput,
  Window,
  XId,
} from "./schemas.js";
import { XSessions } from "./session.js";

const ExpectedRead = Schema.TaggedStruct("ok", {
  scanned: Count,
  truncated: Schema.Boolean,
  window: Schema.NullOr(Window),
  ids: Schema.Array(XId),
  kinds: Schema.optionalKey(Schema.Array(Schema.Array(ReceptionKind))),
  summary: Schema.optionalKey(Schema.String),
});

const Observation = Schema.Union([ExpectedRead, ReadFailure]);

const shared = { id: Schema.String, now: EpochMillis, expect: Observation };

export const XReadVector = Schema.Union([
  Schema.TaggedStruct("x_user", { ...shared, input: UserInput }),
  Schema.TaggedStruct("x_posts", { ...shared, input: PostsInput }),
  Schema.TaggedStruct("x_post", { ...shared, input: PostInput }),
  Schema.TaggedStruct("x_reception", { ...shared, input: ReceptionInput }),
  Schema.TaggedStruct("x_search", { ...shared, input: SearchInput }),
  Schema.TaggedStruct("x_thread", { ...shared, input: ThreadInput }),
]);

export const XReadVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(XReadVector),
});

const success = (
  {
    scanned,
    truncated,
    window,
  }: Omit<typeof ExpectedRead.Type, "_tag" | "ids">,
  ids: readonly string[]
) => ExpectedRead.make({ scanned, truncated, window, ids });

const observe = Match.typeTags<typeof XReadVector.Type>()({
  x_user: ({ input }) =>
    xUser(input).pipe(Effect.map((value) => success(value, [value.user.id]))),
  x_post: ({ input }) =>
    xPost(input).pipe(Effect.map((value) => success(value, [value.post.id]))),
  x_posts: ({ input }) =>
    xPosts(input).pipe(
      Effect.map((value) =>
        success(
          value,
          value.posts.map(({ id }) => id)
        )
      )
    ),
  x_search: ({ input }) =>
    xSearch(input).pipe(
      Effect.map((value) =>
        success(
          value,
          value.posts.map(({ id }) => id)
        )
      )
    ),
  x_reception: ({ input }) =>
    xReception(input).pipe(
      Effect.map((value) => ({
        ...success(
          value,
          value.posts.map(({ post }) => post.id)
        ),
        kinds: value.posts.map(({ kinds }) => kinds),
      }))
    ),
  x_thread: ({ input }) =>
    xThread(input).pipe(
      Effect.map((value) => ({
        ...success(
          value,
          value.posts.map(({ id }) => id)
        ),
        summary: value.summary,
      }))
    ),
});

const encode = Schema.encodeSync(Observation);

export interface XVectorAdapter {
  readonly reader: XReaderService;
  readonly search: XSearchService;
}

export const runXReadVectors = Effect.fn("X.conformance.run")(
  function* runXReadVectors<E, R>(
    vectors: typeof XReadVectors.Type,
    open: (
      vector: typeof XReadVector.Type
    ) => Effect.Effect<XVectorAdapter, E, R>
  ) {
    const clock = yield* Clock.Clock;
    const caller = "vector-reader";
    const session = { principalClass: "shitrat-session", principal: caller };

    const audit = XAudit.of({
      record: Effect.fnUntraced(function* discard() {
        yield* Effect.void;
      }),
    });

    const sessions = XSessions.of({
      find: Effect.fnUntraced(function* find() {
        return yield* Effect.succeedSome(session);
      }),
    });

    return yield* Effect.forEach(
      Effect.fnUntraced(function* runVector(vector: typeof XReadVector.Type) {
        const { reader, search } = yield* open(vector);

        const attempt = yield* Effect.result(
          observe(vector).pipe(
            Effect.provideService(XReader, reader),
            Effect.provideService(XSearch, search),
            Effect.provideService(Clock.Clock, {
              currentTimeMillis: Effect.succeed(vector.now),
              currentTimeMillisUnsafe: () => vector.now,
              currentTimeNanos: clock.currentTimeNanos,
              currentTimeNanosUnsafe: clock.currentTimeNanosUnsafe.bind(clock),
              sleep: clock.sleep.bind(clock),
              monotonicTimeNanos: clock.monotonicTimeNanos,
              monotonicTimeNanosUnsafe:
                clock.monotonicTimeNanosUnsafe.bind(clock),
            }),
            Effect.provideService(XAudit, audit),
            Effect.provideService(XSessions, sessions),
            Effect.provideService(CurrentCaller, caller)
          )
        );

        const actual = encode(
          Result.isSuccess(attempt) ? attempt.success : attempt.failure
        );

        const expected = encode(vector.expect);

        return {
          id: vector.id,
          passed: JSON.stringify(actual) === JSON.stringify(expected),
          actual,
          expected,
        };
      })
    )(vectors.cases);
  }
);
