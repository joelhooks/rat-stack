import { Clock, Effect, Exit, Latch, Option, Stream } from "effect";

import { numbers } from "./lip-kit.js";
import { lipLine } from "./lip-line.js";
import type { LipFrame } from "./lip-line.js";

export type { LipFrame } from "./lip-line.js";

export const lipTopic = numbers.topic;

const batchMs = numbers.batch * 1000;

export interface LipTransport {
  readonly to: string;
  readonly allowed: () => boolean;
  readonly ready?: Effect.Effect<void>;
  readonly send: (
    packet: Uint8Array,
    signal: AbortSignal,
    line: string
  ) => void | Promise<void>;
}

export interface LipLimits {
  readonly capacity?: number;
  readonly waitMs?: number;
  readonly lateMs?: number;
}

export interface LipInput {
  readonly name: string;
  readonly hand: (frame: LipFrame) => Effect.Effect<void>;
  readonly end: Effect.Effect<void>;
}

interface OpenReply {
  readonly input: LipInput;
  readonly onExit: Effect.Effect<void>;
}

interface Reply {
  readonly line: ReturnType<typeof lipLine>;
  readonly stopped: Latch.Latch;
  plays: number;
  queuedMs: number;
}

interface Waiting {
  readonly reply: Reply;
  readonly came: number;
  readonly frame: LipFrame | null;
  readonly durationMs: number;
}

const bounded = (limit: number | undefined, maximum: number) =>
  limit !== undefined && Number.isFinite(limit)
    ? Math.min(limit, maximum)
    : maximum;

const batchOf = (queue: Waiting[], reply: Reply) => {
  const frames: (LipFrame | null)[] = [];
  let duration = 0;
  let first = 0;

  while (queue[0]?.reply === reply && duration < batchMs) {
    const item = queue.shift();

    if (!item) {
      break;
    }

    const { came, frame, durationMs } = item;
    reply.plays = Math.max(reply.plays, came);

    if (!frames.length) {
      first = reply.plays;
    }

    duration += durationMs;
    reply.plays += durationMs;
    reply.queuedMs -= durationMs;
    frames.push(frame);
  }

  return { frames, first };
};

export const openLipSender = Effect.fn("Voice.openLipSender")(
  function* openLipSender(port: LipTransport, limits: LipLimits = {}) {
    const clock = yield* Clock.Clock;
    const now = () => Number(clock.monotonicTimeNanosUnsafe()) / 1e6;
    const capacity = bounded(limits.capacity, numbers.queue);
    const wait = bounded(limits.waitMs, numbers.wait * 1000);
    const late = bounded(limits.lateMs, numbers.late * 1000);
    const replies = new Map<string, Reply>();
    let queue: Waiting[] = [];
    const wake = yield* Latch.make();
    const idle = yield* Latch.make(true);
    let closed = false;
    let failed = 0;
    let dropped = 0;
    let sent = 0;

    const stop = () => {
      closed = true;
      queue.length = 0;
      replies.clear();
      idle.openUnsafe();
      wake.openUnsafe();
    };

    const failure = () => {
      dropped += 1;
      failed += 1;

      if (failed >= numbers.fails) {
        stop();
      }
    };

    const cancel = (reply: Reply) => {
      const { id } = reply.line;

      if (replies.get(id) !== reply) {
        return false;
      }

      replies.delete(id);
      queue = queue.filter((item) => item.reply !== reply);
      reply.stopped.openUnsafe();

      return true;
    };

    const cut = (name: string) => {
      const reply = replies.get(name);

      if (reply) {
        cancel(reply);
      }
    };

    const drop = (reply: Reply) => {
      if (cancel(reply)) {
        failure();
      }
    };

    const permitted = (reply: Reply) => {
      if (closed || reply.stopped.isOpen()) {
        return false;
      }

      if (!port.allowed()) {
        stop();

        return false;
      }

      return !closed && !reply.stopped.isOpen();
    };

    const handoff = Effect.fnUntraced(function* handoff(
      reply: Reply,
      packet: Uint8Array,
      deadline: number
    ) {
      if (port.ready) {
        yield* port.ready;
      }

      yield* Effect.promise((signal) => {
        if (!permitted(reply)) {
          return Promise.resolve();
        }

        if (now() >= deadline) {
          drop(reply);

          return Promise.resolve();
        }

        return Promise.resolve(port.send(packet, signal, reply.line.id));
      });
    });

    const sendBatch = Effect.fnUntraced(function* sendBatch(reply: Reply) {
      const { frames, first } = batchOf(queue, reply);

      if (!permitted(reply)) {
        return;
      }

      for (const packet of reply.line.messages(frames, port.to)) {
        const start = now();
        const deadline = Math.min(first + late, start + wait);

        if (start >= deadline) {
          drop(reply);

          return;
        }

        const result = yield* handoff(reply, packet, deadline).pipe(
          Effect.timeoutOption(deadline - start),
          Effect.raceFirst(reply.stopped.await.pipe(Effect.as(Option.none())))
        );

        if (closed || reply.stopped.isOpen()) {
          return;
        }

        if (Option.isNone(result)) {
          drop(reply);

          return;
        }

        sent += 1;
      }

      if (frames.at(-1) === null) {
        replies.delete(reply.line.id);
        failed = 0;
      }
    });

    const worker = yield* Effect.gen(function* worker() {
      while (true) {
        yield* wake.await;
        yield* Effect.yieldNow;
        wake.closeUnsafe();

        if (closed) {
          return;
        }

        while (queue[0]) {
          const [{ reply }] = queue;
          const result = yield* Effect.exit(sendBatch(reply));

          if (Exit.isFailure(result)) {
            drop(reply);
          }
        }

        idle.openUnsafe();
      }
    }).pipe(Effect.forkScoped);

    const close = () => {
      stop();
      worker.interruptUnsafe();
    };

    yield* Effect.addFinalizer(() => Effect.sync(close));

    const enqueue = (reply: Reply, frame: LipFrame | null) => {
      if (closed || reply.stopped.isOpen()) {
        return;
      }

      if (queue.length >= capacity) {
        drop(reply);

        return;
      }

      try {
        const copy = frame && {
          audio: Uint8Array.from(frame.audio),
          sampleRate: frame.sampleRate,
          channels: frame.channels,
          words: frame.words.map((word) => ({ ...word })),
        };

        const durationMs = copy
          ? (1000 * copy.audio.byteLength) /
            (2 * copy.channels * copy.sampleRate)
          : 0;

        queue.push({ reply, frame: copy, came: now(), durationMs });
        reply.queuedMs += durationMs;
        idle.closeUnsafe();
        wake.openUnsafe();
      } catch {
        drop(reply);
      }
    };

    const open = (name?: string): OpenReply | undefined => {
      if (closed) {
        return undefined;
      }

      let reply: Reply;

      try {
        reply = {
          line: lipLine(name),
          stopped: Latch.makeUnsafe(),
          plays: 0,
          queuedMs: 0,
        };
      } catch {
        failure();

        return undefined;
      }

      const { id } = reply.line;

      if (replies.has(id)) {
        return undefined;
      }

      replies.set(id, reply);
      let ended = false;

      const input: LipInput = {
        name: id,
        hand: (frame) =>
          Effect.suspend(() => {
            if (ended) {
              return Effect.void;
            }

            enqueue(reply, frame);

            if (
              (reply.queuedMs >= batchMs ||
                queue.length >= numbers.queue - 1) &&
              !closed &&
              !reply.stopped.isOpen()
            ) {
              return Effect.yieldNow;
            }

            return Effect.void;
          }),
        end: Effect.sync(() => {
          if (!ended) {
            ended = true;
            enqueue(reply, null);
          }
        }),
      };

      const onExit = Effect.sync(() => {
        if (!ended) {
          cancel(reply);
        }
      });

      return { input, onExit };
    };

    const wrap = <A extends LipFrame, E, R>(
      frames: Stream.Stream<A, E, R>,
      name?: string
    ) => {
      const reply = open(name);

      if (!reply) {
        return frames;
      }

      return frames.pipe(
        Stream.tap(reply.input.hand),
        Stream.onEnd(reply.input.end),
        Stream.ensuring(reply.onExit)
      );
    };

    return {
      wrap,
      start: (name?: string) => open(name)?.input,
      cut,
      close,
      idle: idle.await,
      status: () => ({ closed, dropped, failed, sent, queued: queue.length }),
    };
  }
);

export type LipSender = Effect.Success<ReturnType<typeof openLipSender>>;
