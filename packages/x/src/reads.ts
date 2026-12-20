import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import {
  Array as Arr,
  Cause,
  Clock,
  DateTime,
  Effect,
  Exit,
  Match,
  Option,
  References,
  Schema,
} from "effect";
import { RE2 } from "re2-wasm";

import { XAudit, auditSpan } from "./audit.js";
import type { PacingEvent, ReadAction, XAuditRecord } from "./audit.js";
import {
  InvalidRegex,
  NotFound,
  OutsideWindow,
  RateLimited,
  Unauthorized,
  Unavailable,
} from "./failures.js";
import type { ReadFailure } from "./failures.js";
import { providerCaller } from "./pacing.js";
import type { CallProvider } from "./pacing.js";
import { XReader, XSearch } from "./ports.js";
import { contentSafe, quiet } from "./privacy.js";
import {
  Post,
  PostBatch,
  ScanLimit,
  ThreadBatch,
  TrendsRead,
  User,
} from "./schemas.js";
import type {
  PostInput,
  PostsInput,
  ReceptionInput,
  ReceptionKind,
  SearchInput,
  ThreadInput,
  TrendsInput,
  UserInput,
  Window,
} from "./schemas.js";
import { CallerId, fleetSession, XSessions } from "./session.js";

export const RecentSpanMillis = 7 * 24 * 60 * 60 * 1000;

const validCaller = Schema.is(CallerId);

const decodeRead = <S extends Schema.Decoder<Schema.Json>>(schema: S) => {
  const decode = Schema.decodeUnknownEffect(schema);

  return Effect.fnUntraced(function* readResponse(raw: S["Type"]) {
    const value = yield* Effect.option(decode(raw));

    return Option.isSome(value) && contentSafe(value.value)
      ? value.value
      : yield* new Unavailable();
  });
};

const decodeUser = decodeRead(User);

const decodePost = decodeRead(Post);

const decodeBatch = decodeRead(PostBatch);

const decodeThread = decodeRead(ThreadBatch);

const decodeTrends = decodeRead(TrendsRead);

const canonicalFailure = (failure: typeof ReadFailure.Type) =>
  Match.valueTags(failure, {
    RateLimited: ({ resetAt }) => new RateLimited({ resetAt }),
    Unauthorized: () => new Unauthorized(),
    NotFound: () => new NotFound(),
    Unavailable: () => new Unavailable(),
    OutsideWindow: ({ earliest, until }) =>
      new OutsideWindow({ earliest, until }),
    InvalidRegex: () => new InvalidRegex(),
  });

const readX = <A, I, R>(
  action: typeof ReadAction.Type,
  read: (
    input: I,
    now: number,
    call: CallProvider
  ) => Effect.Effect<
    { readonly value: A; readonly resultCount: number },
    typeof ReadFailure.Type,
    R
  >
) =>
  Effect.fnUntraced(function* runRead(input: I) {
    const caller = yield* CurrentCaller;
    const sessions = yield* XSessions;
    const audit = yield* XAudit;
    const time = yield* Clock.currentTimeMillis;
    const pacing: (typeof PacingEvent.Type)[] = [];

    const safeCaller =
      caller !== null && validCaller(caller) && contentSafe(caller)
        ? caller
        : null;

    const operation = Effect.gen(function* admittedRead() {
      if (safeCaller === null) {
        return yield* new Unauthorized();
      }

      const start = fleetSession(yield* sessions.find(safeCaller));

      if (Option.isNone(start)) {
        return yield* new Unauthorized();
      }

      const confirmSession = Effect.gen(function* confirmSession() {
        const end = fleetSession(yield* sessions.find(safeCaller));

        if (
          Option.isNone(end) ||
          start.value.principal !== end.value.principal
        ) {
          return yield* new Unauthorized();
        }

        return yield* Effect.void;
      });

      const call = yield* providerCaller(safeCaller, confirmSession, pacing);
      const result = yield* Effect.result(read(input, time, call));
      yield* confirmSession;

      return yield* Effect.fromResult(result);
    }).pipe(
      Effect.mapError(canonicalFailure),
      Effect.catchDefect(() => Effect.fail(new Unavailable())),
      quiet
    );

    const { value } = yield* operation.pipe(
      Effect.onExit(
        Effect.fnUntraced(function* recordRead(exit) {
          const outcome = Exit.isSuccess(exit)
            ? "ok"
            : Option.match(Cause.findErrorOption(exit.cause), {
                onNone: () => "aborted" as const,
                onSome: ({ _tag }) => _tag,
              });

          const receipt: typeof XAuditRecord.Type = {
            caller: safeCaller,
            action,
            time,
            outcome,
            resultCount: Exit.isSuccess(exit) ? exit.value.resultCount : 0,
          };

          yield* audit
            .record(pacing.length === 0 ? receipt : { ...receipt, pacing })
            .pipe(quiet);
          yield* auditSpan(outcome).pipe(
            Effect.provideService(References.TracerSpanAnnotations, {}),
            Effect.provideService(References.TracerSpanLinks, []),
            Effect.ignore
          );
        })
      )
    );

    return value;
  });

const getWindow = Effect.fnUntraced(function* getWindow(
  since: number,
  until: number,
  earliest: number
) {
  if (since < earliest || since >= until) {
    return yield* new OutsideWindow({ earliest, until });
  }

  return { since, until };
});

const recentWindow = (since: number, until: number) =>
  getWindow(since, until, Math.max(0, until - RecentSpanMillis));

const result = <A>(value: A, resultCount: number) => ({ value, resultCount });

const single = { scanned: 1, truncated: false, window: null };

const inWindow = (post: typeof Post.Type, window: typeof Window.Type) =>
  Option.match(DateTime.make(post.created_at), {
    onNone: () => false,
    onSome: (date) => {
      const time = DateTime.toEpochMillis(date);

      return window.since <= time && time < window.until;
    },
  });

const urls = (post: typeof Post.Type) => post.entities?.urls ?? [];

const windowPosts = (
  batch: typeof PostBatch.Type,
  window: typeof Window.Type
) =>
  Arr.dedupeWith(
    batch.data.filter((post) => inWindow(post, window)),
    (left, right) => left.id === right.id
  );

const page = <A>(
  batch: typeof PostBatch.Type,
  window: typeof Window.Type,
  matches: readonly A[],
  limit = 20
) => {
  const posts = matches.slice(0, limit);

  return result(
    {
      scanned: batch.data.length,
      truncated: batch.hasMore || matches.length > limit,
      window,
      posts,
    },
    posts.length
  );
};

const regexFilter = Effect.fnUntraced(function* regexFilter(
  pattern: string | undefined
) {
  if (pattern === undefined) {
    return () => true;
  }

  const regex = yield* Effect.try({
    try: () => new RE2(pattern, "u"),
    catch: () => new InvalidRegex(),
  });

  return (post: typeof Post.Type) =>
    regex.test(post.text) ||
    urls(post).some(({ expanded_url }) => regex.test(expanded_url));
});

const linksDomain = (post: typeof Post.Type, domain: string) =>
  urls(post).some(({ expanded_url }) => {
    const url = URL.parse(expanded_url);

    return (
      url !== null &&
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === domain || url.hostname.endsWith(`.${domain}`))
    );
  });

const classifyReception = (
  post: typeof Post.Type,
  id: string,
  authorId: string,
  domain: string
) => {
  const refs = post.referenced_tweets ?? [];
  const kinds: (typeof ReceptionKind.Type)[] = [];

  if (refs.some((ref) => ref.id === id && ref.type === "replied_to")) {
    kinds.push("reply");
  }

  if (refs.some((ref) => ref.id === id && ref.type === "quoted")) {
    kinds.push("quote");
  }

  if (post.author_id !== authorId && linksDomain(post, domain)) {
    kinds.push("domainLink");
  }

  return Arr.isArrayNonEmpty(kinds) ? [{ post, kinds }] : [];
};

const getPost = Effect.fnUntraced(function* getPost(
  id: string,
  call: CallProvider
) {
  const reader = yield* XReader;
  const post = yield* decodePost(yield* call(() => reader.post(id)));

  return post.id === id ? post : yield* new Unavailable();
});

export const xUser = readX(
  "x_user",
  Effect.fnUntraced(function* readUser(
    { handle }: typeof UserInput.Type,
    _now: number,
    call: CallProvider
  ) {
    const reader = yield* XReader;

    const user = yield* decodeUser(
      yield* call(() => reader.user(handle.toLowerCase()))
    );

    if (user.username.toLowerCase() !== handle.toLowerCase()) {
      return yield* new NotFound();
    }

    return result({ ...single, user }, 1);
  })
);

export const xPost = readX(
  "x_post",
  Effect.fnUntraced(function* readPost(
    { id }: typeof PostInput.Type,
    _now: number,
    call: CallProvider
  ) {
    const post = yield* getPost(id, call);

    return result({ ...single, post }, 1);
  })
);

export const xPosts = readX(
  "x_posts",
  Effect.fnUntraced(function* readPosts(
    { userId, since, limit, regex }: typeof PostsInput.Type,
    now: number,
    call: CallProvider
  ) {
    const window = yield* getWindow(since, now, 0);
    const matches = yield* regexFilter(regex);
    const reader = yield* XReader;

    const batch = yield* decodeBatch(
      yield* call(() => reader.posts({ userId, window, scanLimit: ScanLimit }))
    );

    const posts = windowPosts(batch, window).filter(
      (post) => post.author_id === userId && matches(post)
    );

    return page(batch, window, posts, limit);
  })
);

export const xReception = readX(
  "x_reception",
  Effect.fnUntraced(function* readReception(
    { id, domain, since, limit }: typeof ReceptionInput.Type,
    now: number,
    call: CallProvider
  ) {
    const window = yield* recentWindow(since, now);
    const { author_id: authorId } = yield* getPost(id, call);
    const reader = yield* XReader;
    const normalized = domain.toLowerCase();

    const batch = yield* decodeBatch(
      yield* call(() =>
        reader.reception({
          id,
          authorId,
          domain: normalized,
          window,
          scanLimit: ScanLimit,
        })
      )
    );

    const posts = windowPosts(batch, window).flatMap((post) =>
      post.id === id ? [] : classifyReception(post, id, authorId, normalized)
    );

    return page(batch, window, posts, limit);
  })
);

export const xSearch = readX(
  "x_search",
  Effect.fnUntraced(function* readSearch(
    { query, since, limit }: typeof SearchInput.Type,
    now: number,
    call: CallProvider
  ) {
    const window = yield* recentWindow(since, now);
    const reader = yield* XReader;

    const batch = yield* decodeBatch(
      yield* call(() => reader.search({ query, window, scanLimit: ScanLimit }))
    );

    return page(batch, window, windowPosts(batch, window), limit);
  })
);

export const xThread = readX(
  "x_thread",
  Effect.fnUntraced(function* readThread(
    { id, since, limit }: typeof ThreadInput.Type,
    now: number,
    call: CallProvider
  ) {
    const window = yield* recentWindow(since, now);
    const search = yield* XSearch;

    const batch = yield* decodeThread(
      yield* call(() => search.thread({ id, window, scanLimit: ScanLimit }))
    );

    const { value, resultCount } = page(
      batch,
      window,
      windowPosts(batch, window),
      limit
    );

    return result({ ...value, summary: batch.summary }, resultCount);
  })
);

export const xTrends = readX(
  "x_trends",
  Effect.fnUntraced(function* readTrends(
    input: typeof TrendsInput.Type,
    _now: number,
    call: CallProvider
  ) {
    const reader = yield* XReader;
    const trends = yield* decodeTrends(yield* call(() => reader.trends(input)));

    return result(trends, trends.topics.length);
  })
);
