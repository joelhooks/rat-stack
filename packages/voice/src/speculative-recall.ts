import {
  Cache,
  Clock,
  Effect,
  Exit,
  FiberHandle,
  Option,
  References,
} from "effect";

import type { Turn, VoiceConfig } from "./contracts.js";
import { MemoryUnavailable } from "./errors.js";
import type { RecallProvider } from "./ports.js";

const normalizeText = (text: string) =>
  text.normalize("NFC").trim().toLowerCase().replaceAll(/\s+/gu, " ");

export const normalizeUtteranceForPrewarm = (text: string) =>
  normalizeText(text)
    .replace(/[.!?]+$/u, "")
    .trimEnd();

export const sameTurn = (left: typeof Turn.Type, right: typeof Turn.Type) => {
  const key = normalizeText(left.text);

  return (
    /[^.!?\s]/u.test(key) &&
    left.revision === right.revision &&
    key === normalizeText(right.text)
  );
};

export const openRecall = Effect.fnUntraced(function* openRecall(
  memory: Effect.Success<typeof RecallProvider>,
  config: typeof VoiceConfig.Type,
  canRead: () => boolean
) {
  const handle = yield* FiberHandle.make();

  const lookup = Effect.fn("Voice.lookup")(function* lookup(text: string) {
    if (!canRead()) {
      return yield* new MemoryUnavailable();
    }

    const start = yield* Clock.currentTimeMillis;
    const notes = yield* memory.lookup(text);

    if (!canRead()) {
      return yield* new MemoryUnavailable();
    }

    return {
      notes: Object.freeze([...notes]),
      elapsed: (yield* Clock.currentTimeMillis) - start,
    };
  });

  const cache = yield* Cache.makeWith(lookup, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? config.recallTtlMs : 0),
  });

  let candidate: { key: string; revision: string } | undefined;

  const matches = (key: string, revision: string) =>
    candidate?.key === key && candidate.revision === revision;

  const reset = Effect.fnUntraced(function* reset() {
    candidate = undefined;
    yield* Cache.invalidateAll(cache);
    const previous = yield* FiberHandle.get(handle);

    if (Option.isSome(previous)) {
      previous.value.interruptUnsafe();
    }
  });

  const prewarm = Effect.fn("Voice.prewarm")(function* prewarm(
    turn: typeof Turn.Type
  ) {
    if (!canRead()) {
      return;
    }

    const text = normalizeUtteranceForPrewarm(turn.text);

    if (
      matches(text, turn.revision) &&
      (Option.isSome(yield* FiberHandle.get(handle)) ||
        (yield* Cache.has(cache, text)))
    ) {
      return;
    }

    yield* reset();

    if (!text) {
      return;
    }

    candidate = { key: text, revision: turn.revision };
    const cause = yield* Effect.option(Effect.currentSpan);

    const read = Cache.get(cache, text).pipe(
      Effect.delay(config.debounceMs),
      Effect.catchTag("MemoryUnavailable", () => Effect.void),
      Effect.asVoid,
      Effect.withSpan("Voice.prefetch", {
        root: true,
        links: Option.toArray(cause).map((span) => ({ span, attributes: {} })),
      }),
      Effect.provideService(References.TracerSpanAnnotations, {}),
      Effect.provideService(References.TracerSpanLinks, [])
    );

    yield* FiberHandle.run(handle, Effect.interruptible(read));
  });

  const take = Effect.fn("Voice.recall")(function* take(
    turn: typeof Turn.Type
  ) {
    const key = normalizeUtteranceForPrewarm(turn.text);

    if (!canRead() || !matches(key, turn.revision)) {
      return Option.none();
    }

    return yield* Cache.getSuccess(cache, key);
  });

  return { prewarm, take, reset };
});
