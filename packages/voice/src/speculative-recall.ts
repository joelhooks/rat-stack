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

export const normalizeUtteranceForPrewarm = (text: string) =>
  text
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .replace(/[.!?]+$/u, "")
    .trimEnd();

export const sameTurn = (left: typeof Turn.Type, right: typeof Turn.Type) => {
  const key = normalizeUtteranceForPrewarm(left.text);

  return (
    key.length > 0 &&
    left.revision === right.revision &&
    key === normalizeUtteranceForPrewarm(right.text)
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

    if (
      !canRead() ||
      notes.some((note) => /^memory is down[.!]?$/iu.test(note.trim()))
    ) {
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

  let candidate: typeof Turn.Type | undefined;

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
      candidate &&
      sameTurn(candidate, turn) &&
      (Option.isSome(yield* FiberHandle.get(handle)) ||
        (yield* Cache.has(cache, text)))
    ) {
      return;
    }

    yield* reset();

    if (!text) {
      return;
    }

    candidate = { ...turn };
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
    if (!canRead() || !candidate || !sameTurn(candidate, turn)) {
      return Option.none();
    }

    return yield* Cache.getSuccess(
      cache,
      normalizeUtteranceForPrewarm(turn.text)
    );
  });

  return { prewarm, take, reset };
});
