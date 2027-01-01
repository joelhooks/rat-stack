import {
  Array as Arr,
  Cause,
  Effect,
  Latch,
  Option,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect";

import { RatAffectPacket, TimedWord, validPlayout } from "./contracts.js";
import type {
  AffectKind,
  ReplyErrorType,
  ReplyOutcome,
  Turn,
  VoiceConfig,
} from "./contracts.js";
import { CallRefused, ReplyRefused } from "./errors.js";
import type { LipSender } from "./lip-sender.js";
import type { AvatarSink, VoiceTransport, Batch } from "./ports.js";
import { knownErrorType, replyErrorType } from "./reply-error.js";
import { replyLips } from "./reply-lips.js";
import { sameTurn } from "./speculative-recall.js";
import type { SafeVoiceTimingRecorder } from "./timing.js";

interface Failure {
  readonly reason?: NonNullable<typeof ReplyOutcome.Type.reason>;
  readonly errorType: typeof ReplyErrorType.Type;
}

interface Pending {
  readonly replyId: number;
  readonly turn: typeof Turn.Type | undefined;
  readonly pickedUp: Effect.Effect<unknown, CallRefused> | undefined;
  sentMs: number;
  waitingMs: number;
  waiting: number;
  readonly space: Latch.Latch;
  readonly lips: ReturnType<typeof replyLips> | undefined;
  readonly queue: Queue.Queue<Batch, Cause.Done>;
}

const maxLeadMs = 25_000;

const durationMs = (batch: Batch) =>
  (1000 * batch.audio.byteLength) / (2 * batch.channels * batch.sampleRate);

const valid = Schema.is(RatAffectPacket);

const hasText = Schema.is(Schema.Struct({ text: Schema.String }));

const timed = Schema.is(TimedWord);

const copyWords = (words: Batch["words"]) => {
  if (!Arr.isArray(words)) {
    return [];
  }

  return words.filter(hasText).map((word) => {
    if (timed(word) && word.endTime >= word.startTime) {
      const { text, startTime, endTime } = word;

      return { text, startTime, endTime };
    }

    return { text: word.text };
  });
};

const stale = () => new ReplyRefused({ reason: "stale" });

export const replyGate = (
  transport: Effect.Success<typeof VoiceTransport>,
  avatar: Effect.Success<typeof AvatarSink>,
  config: typeof VoiceConfig.Type,
  to: string,
  verified: boolean,
  timing?: SafeVoiceTimingRecorder
) => {
  let active: Pending | undefined;
  let outcome = Option.none<typeof ReplyOutcome.Type>();

  const settle = (reply: Pending, result: "finished" | "cut" | Failure) => {
    const { replyId, sentMs } = reply;

    const queued =
      result === "finished" || !sentMs ? 0 : transport.queuedMs(replyId);

    const playedMs = Math.max(0, sentMs - queued);

    outcome = Option.some(
      result === "finished" || result === "cut"
        ? { replyId, playedMs, outcome: result }
        : { replyId, playedMs, outcome: "failed", ...result }
    );
    timing?.flushVoice(replyId);

    if (reply.turn === undefined) {
      timing?.greetingEnd();
    }
  };

  let lastPlayed = 0;
  let sequence = 0;
  let online = true;

  const connected = () => {
    online &&= transport.connected();

    return online;
  };

  const emit = (id: number, kind: typeof AffectKind.Type) => {
    const packet = {
      kind,
      n: sequence + 1,
      to,
      ttl_ms: config.affectTtlMs,
      v: 1,
    } as const;

    if (verified && valid(packet)) {
      sequence += 1;
      avatar.affect(id, packet);
    }
  };

  const cancel = Effect.fnUntraced(function* cancel(
    id: number,
    interrupted: boolean,
    failure?: Failure
  ) {
    if (active?.replyId !== id || (interrupted && !active.turn)) {
      return;
    }

    const reply = active;
    const { queue } = reply;
    active = undefined;
    reply.lips?.cut();
    Queue.endUnsafe(queue);
    Queue.shutdownUnsafe(queue);
    reply.space.openUnsafe();

    const measured = yield* Effect.exit(
      Effect.sync(() => {
        settle(reply, failure ?? "cut");
      })
    );

    if (lastPlayed !== id) {
      if (reply.lips?.handed() === true) {
        avatar.clear(id);
      }

      yield* measured;

      return;
    }

    const clearAvatar = Effect.sync(() => {
      if (verified) {
        avatar.clear(id);
      }
    });

    yield* Effect.sync(() => {
      transport.clear(id);
    }).pipe(
      Effect.ensuring(clearAvatar),
      Effect.ensuring(
        Effect.sync(() => {
          if (verified && interrupted && connected()) {
            emit(id, "barge_in");
          }
        })
      )
    );
    yield* measured;
  });

  const fail = Effect.fnUntraced(function* fail(
    id: number,
    reason: "synthesis" | "model",
    errorType: typeof ReplyErrorType.Type
  ) {
    if (active?.replyId !== id) {
      return false;
    }

    yield* cancel(id, false, {
      reason,
      errorType: knownErrorType(errorType) ? errorType : "Unknown",
    });

    return true;
  }, Effect.uninterruptible);

  const open = Effect.fnUntraced(function* open(
    replyId: number,
    turn?: typeof Turn.Type,
    pickedUp?: Effect.Effect<unknown, CallRefused>
  ) {
    const queue = yield* Queue.bounded<Batch, Cause.Done>(
      config.maxPendingBatches
    );

    active = {
      replyId,
      turn: turn && { ...turn },
      pickedUp,
      queue,
      sentMs: 0,
      waiting: 0,
      waitingMs: 0,
      space: Latch.makeUnsafe(),
      lips: verified ? replyLips(replyId) : undefined,
    };

    if (turn === undefined) {
      timing?.greetingOpen();
    }
  });

  const matches = (id: number, turn: typeof Turn.Type) =>
    active?.replyId === id &&
    active.turn !== undefined &&
    sameTurn(active.turn, turn);

  const push = Effect.fn("Voice.push")(function* push(
    id: number,
    batch: Batch,
    mode: "offer" | "wait" = "offer"
  ) {
    if (
      active?.replyId !== id ||
      !Predicate.isTagged(active.queue.state, "Open")
    ) {
      return yield* stale();
    }

    if (!validPlayout(batch)) {
      return yield* new ReplyRefused({ reason: "invalid" });
    }

    const reply = active;
    const ms = durationMs(batch);

    const copy = {
      audio: Uint8Array.from(batch.audio),
      channels: batch.channels,
      sampleRate: batch.sampleRate,
      expressions: [...batch.expressions],
      words: copyWords(batch.words),
    };

    const lead = () =>
      reply.waitingMs + ms + (reply.sentMs ? transport.queuedMs(id) : 0);

    while (
      reply.waiting >= config.maxPendingBatches ||
      (reply.waiting > 0 && lead() >= maxLeadMs)
    ) {
      if (mode === "offer") {
        return yield* new ReplyRefused({ reason: "full" });
      }

      reply.space.closeUnsafe();
      yield* reply.space.await;

      if (active !== reply || !Predicate.isTagged(reply.queue.state, "Open")) {
        return yield* stale();
      }
    }

    if (!Queue.offerUnsafe(reply.queue, copy)) {
      return yield* new ReplyRefused({ reason: "full" });
    }

    if (lead() >= maxLeadMs) {
      reply.lips?.cut();
    }

    reply.waiting += 1;
    reply.waitingMs += ms;

    return yield* reply.lips?.accept(copy) ?? Effect.void;
  });

  const finish = Effect.fn("Voice.finish")(function* finish(id: number) {
    const reply = active;

    if (reply?.replyId !== id || !Queue.endUnsafe(reply.queue)) {
      return yield* stale();
    }

    reply.space.openUnsafe();

    return yield* Effect.void;
  });

  const run = Effect.fn("Voice.playout")(
    function* run(id: number, sender: LipSender | undefined) {
      const reply = active;

      if (!reply || reply.replyId !== id) {
        return;
      }

      const ownsOutput = () => connected() && active === reply;

      const stopped = () =>
        active === reply
          ? Effect.fail(new CallRefused({ reason: "disconnected" }))
          : Effect.void;

      if (reply.pickedUp) {
        yield* reply.pickedUp;

        if (active !== reply) {
          return;
        }

        if (!connected()) {
          yield* stopped();

          return;
        }
      }

      if (sender && reply.lips) {
        yield* reply.lips.start(sender);
      }

      const publish = Effect.fnUntraced(function* publish(batch: Batch) {
        if (active !== reply) {
          return yield* Effect.void;
        }

        yield* transport.ready(id, batch);

        if (!ownsOutput()) {
          return yield* stopped();
        }

        const firstFrame = lastPlayed !== id;

        if (firstFrame) {
          lastPlayed = id;
          emit(id, "speaking");

          if (!ownsOutput()) {
            return yield* stopped();
          }
        }

        transport.play(id, batch);

        if (firstFrame) {
          if (reply.turn === undefined) {
            timing?.greetingStart();
          }

          timing?.ttsFirstFrame(id);
        }

        const ms = durationMs(batch);
        reply.sentMs += ms;
        reply.waitingMs -= ms;
        reply.waiting -= 1;
        reply.space.openUnsafe();

        if (verified) {
          for (const cue of batch.expressions) {
            if (!ownsOutput()) {
              return yield* stopped();
            }

            emit(id, cue);
          }
        }

        return yield* Effect.void;
      });

      yield* Stream.fromEffectRepeat(Queue.take(reply.queue)).pipe(
        Stream.runForEach(publish)
      );

      if (active === reply) {
        yield* transport.drained(id);

        if (active === reply) {
          if (!connected()) {
            yield* stopped();

            return;
          }

          settle(reply, "finished");
          yield* reply.lips?.end ?? Effect.void;
          active = undefined;
        }
      }
    },
    (work, id, _sender) =>
      Effect.onError(work, (cause) => {
        const error = Option.getOrUndefined(Cause.findErrorOption(cause));

        return cancel(
          id,
          false,
          error?.reason === "subscription-timeout"
            ? { reason: error.reason, errorType: "TimeoutException" }
            : { errorType: replyErrorType(cause) }
        );
      })
  );

  return {
    open,
    push,
    finish,
    matches,
    cancel,
    fail,
    run,
    connected,
    lastOutcome: () => outcome,
    state: (id: number, phase: "listening" | "thinking") => {
      if (verified && connected()) {
        emit(id, phase);
      }
    },
  };
};
