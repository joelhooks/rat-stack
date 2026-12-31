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
  access: () => "unverified" | "disconnected" | "inactive" | "allowed"
) {
  const handle = yield* FiberHandle.make();

  const lookup = Effect.fn("Voice.lookup")(function* lookup(text: string) {
    if (access() !== "allowed") {
      return yield* new MemoryUnavailable();
    }

    const start = yield* Clock.currentTimeMillis;
    const notes = yield* memory.lookup(text);

    if (access() !== "allowed") {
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

  interface Candidate {
    key: string;
    revision: string;
    state: "pending" | "unavailable" | "completed";
  }

  let candidate: Candidate | undefined;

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
    if (access() !== "allowed") {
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

    const next: Candidate = {
      key: text,
      revision: turn.revision,
      state: "pending",
    };

    candidate = next;
    const cause = yield* Effect.option(Effect.currentSpan);

    const read = Cache.get(cache, text).pipe(
      Effect.delay(config.debounceMs),
      Effect.tap(() =>
        Effect.sync(() => {
          next.state = "completed";
        })
      ),
      Effect.catchTag("MemoryUnavailable", () =>
        Effect.sync(() => {
          next.state = "unavailable";
        })
      ),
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

  const result = Effect.fn("Voice.recall")(function* result(
    turn: typeof Turn.Type
  ) {
    const allowed = access();

    if (allowed !== "allowed") {
      return { reason: allowed } as const;
    }

    const key = normalizeUtteranceForPrewarm(turn.text);
    const current = candidate;

    if (!current) {
      return { reason: "not-started" } as const;
    }

    if (!matches(key, turn.revision)) {
      return { reason: "mismatch" } as const;
    }

    const hit = yield* Cache.getSuccess(cache, key);

    if (Option.isSome(hit)) {
      return {
        reason: hit.value.notes.length ? "hit" : "empty",
        value: hit.value,
      } as const;
    }

    return {
      reason: current.state === "completed" ? "expired" : current.state,
    } as const;
  });

  const take = (turn: typeof Turn.Type) =>
    result(turn).pipe(
      Effect.map((answer) =>
        "value" in answer ? Option.some(answer.value) : Option.none()
      )
    );

  return { prewarm, take, result, reset };
});
