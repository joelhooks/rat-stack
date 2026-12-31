import { Effect, Option, Predicate, Queue, Schema, Stream } from "effect";
import type { Cause } from "effect";

import { MediaBatch, RatAffectPacket } from "./contracts.js";
import type {
  AffectKind,
  ReplyOutcome,
  Turn,
  VoiceConfig,
} from "./contracts.js";
import { CallRefused, ReplyRefused } from "./errors.js";
import type { AvatarSink, VoiceTransport, Batch } from "./ports.js";
import { sameTurn } from "./speculative-recall.js";

interface Pending {
  readonly replyId: number;
  readonly turn: typeof Turn.Type | undefined;
  sentMs: number;
  readonly queue: Queue.Queue<Batch, Cause.Done>;
}

const valid = Schema.is(RatAffectPacket);

const validBatch = Schema.is(MediaBatch);

const stale = () => new ReplyRefused({ reason: "stale" });

export const replyGate = (
  transport: Effect.Success<typeof VoiceTransport>,
  avatar: Effect.Success<typeof AvatarSink>,
  config: typeof VoiceConfig.Type,
  to: string,
  verified: boolean
) => {
  let active: Pending | undefined;
  let outcome = Option.none<typeof ReplyOutcome.Type>();

  const settle = (
    reply: Pending,
    result: typeof ReplyOutcome.Type.outcome,
    reason?: typeof ReplyOutcome.Type.reason
  ) => {
    const { replyId, sentMs } = reply;

    const queued =
      result === "finished" || !sentMs ? 0 : transport.queuedMs(replyId);

    const summary = {
      replyId,
      outcome: result,
      playedMs: Math.max(0, sentMs - queued),
    };

    outcome = Option.some(
      reason === undefined ? summary : { ...summary, reason }
    );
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
    reason: "cut" | "failed" = "cut",
    failure?: typeof ReplyOutcome.Type.reason
  ) {
    if (active?.replyId !== id || (interrupted && !active.turn)) {
      return;
    }

    const reply = active;
    const { queue } = reply;
    active = undefined;
    Queue.endUnsafe(queue);
    Queue.shutdownUnsafe(queue);

    const measured = yield* Effect.exit(
      Effect.sync(() => {
        settle(reply, reason, failure);
      })
    );

    if (lastPlayed !== id) {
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
    reason: "synthesis" | "model"
  ) {
    if (active?.replyId !== id) {
      return false;
    }

    yield* cancel(id, false, "failed", reason);

    return true;
  }, Effect.uninterruptible);

  const open = Effect.fnUntraced(function* open(
    replyId: number,
    turn?: typeof Turn.Type
  ) {
    const queue = yield* Queue.bounded<Batch, Cause.Done>(
      config.maxPendingBatches
    );

    active = { replyId, turn: turn && { ...turn }, queue, sentMs: 0 };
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

    if (!validBatch(batch)) {
      return yield* new ReplyRefused({ reason: "invalid" });
    }

    const base = {
      audio: Uint8Array.from(batch.audio),
      channels: batch.channels,
      sampleRate: batch.sampleRate,
      expressions: [...batch.expressions],
    };

    const copy = batch.lips
      ? { ...base, lips: Uint8Array.from(batch.lips) }
      : base;

    if (mode === "wait") {
      if (!(yield* Queue.offer(active.queue, copy))) {
        return yield* stale();
      }
    } else if (!Queue.offerUnsafe(active.queue, copy)) {
      return yield* new ReplyRefused({ reason: "full" });
    }

    return yield* Effect.void;
  });

  const finish = Effect.fn("Voice.finish")(function* finish(id: number) {
    if (active?.replyId !== id || !Queue.endUnsafe(active.queue)) {
      return yield* stale();
    }

    return yield* Effect.void;
  });

  const run = Effect.fn("Voice.playout")(
    function* run(id: number) {
      const reply = active;

      if (!reply || reply.replyId !== id) {
        return;
      }

      const ownsOutput = () => connected() && active === reply;

      const stopped = () =>
        active === reply
          ? Effect.fail(new CallRefused({ reason: "disconnected" }))
          : Effect.void;

      const publish = Effect.fnUntraced(function* publish(batch: Batch) {
        if (active !== reply) {
          return yield* Effect.void;
        }

        yield* transport.ready(id, batch);

        if (!ownsOutput()) {
          return yield* stopped();
        }

        if (lastPlayed !== id) {
          lastPlayed = id;
          emit(id, "speaking");

          if (!ownsOutput()) {
            return yield* stopped();
          }
        }

        transport.play(id, batch);
        reply.sentMs +=
          (1000 * batch.audio.length) / (2 * batch.channels * batch.sampleRate);

        if (verified) {
          if (batch.lips) {
            if (!ownsOutput()) {
              return yield* stopped();
            }

            avatar.lips(id, batch.lips);
          }

          for (const cue of batch.expressions) {
            if (!ownsOutput()) {
              return yield* stopped();
            }

            emit(id, cue);
          }
        }

        return yield* Effect.void;
      });

      yield* Stream.fromQueue(reply.queue).pipe(Stream.runForEach(publish));

      if (active === reply) {
        yield* transport.drained(id);

        if (active === reply) {
          if (!connected()) {
            yield* stopped();

            return;
          }

          settle(reply, "finished");
          active = undefined;
        }
      }
    },
    (work, id) => Effect.onError(work, () => cancel(id, false, "failed"))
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
