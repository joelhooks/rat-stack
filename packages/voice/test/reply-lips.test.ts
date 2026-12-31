import { once } from "node:events";

import { assert, expect, it } from "@effect/vitest";
import { makeBarrier } from "@rat-stack/spec";
import { Effect, Fiber, Latch, Option, Stream } from "effect";
import { TestClock } from "effect/testing";

import { converse } from "../src/conversation.js";
import {
  AvatarSink,
  CallRefused,
  Caller,
  SttProvider,
  VoiceTransport,
  makePrompt,
  openCall,
} from "../src/index.js";
import { openLipSender } from "../src/lip-sender.js";
import { elevenLabs } from "../src/livekit.js";
import { replyGate } from "../src/reply-gate.js";
import { replyLips } from "../src/reply-lips.js";
import { recordingStudio } from "../src/testing.js";
import { call, config, listen, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";
import { speechWire } from "./wire.js";

const frame = (value = 7) => ({
  audio: new Uint8Array(1600 * 2).fill(value),
  sampleRate: 16_000,
  channels: 1,
  expressions: [],
  words: [],
});

const packets = (studio: ReturnType<typeof recordingStudio>) =>
  studio.lips.map(({ packet }) => readPacket(packet));

for (const [capacity, count] of [
  [64, 64],
  [300, 249],
] as const) {
  it.effect(
    `releases ${count * 100} ms of queued speech at commit before the first audio write`,
    () =>
      Effect.gen(function* burst() {
        const ready = yield* Latch.make();
        const delivered = yield* Latch.make();
        const playout = new EventTarget();
        const handedOver = once(playout, "ready");
        const ended = yield* Latch.make();

        const studio = recordingStudio({
          admitted: call,
          beforePlay: () => {
            playout.dispatchEvent(new Event("ready"));

            return ready.await;
          },
          onOutput: (kind) => {
            if (kind !== "lips") {
              return;
            }

            const lastBytes = studio.lips.at(-1)?.packet;
            const last = lastBytes && readPacket(lastBytes);

            if (last?.end === 1) {
              ended.openUnsafe();
            } else if (
              last &&
              last.hop + Buffer.from(last.loud, "base64").length / 5 ===
                count * 10 - 1
            ) {
              delivered.openUnsafe();
            }
          },
        });

        const session = yield* openCall(call, {
          ...config,
          maxPendingBatches: capacity,
        }).pipe(
          Effect.updateService(AvatarSink, (avatar) => ({
            ...avatar,
            lips: (id, packet, signal) =>
              handedOver.then(() => {
                if (signal.aborted) {
                  delivered.openUnsafe();

                  return;
                }

                return avatar.lips(id, packet, signal);
              }),
          })),
          Effect.provide(studio.layer)
        );

        yield* session.skipGreeting();
        const id = yield* session.prepare(turn);
        const wire = yield* speechWire;
        wire.setOpeningSamples(count * 1600);

        const frames = yield* Stream.runCollect(
          elevenLabs(wire.options).synthesize(config.tts, Stream.succeed("OK."))
        );

        expect(frames).toHaveLength(count);

        for (const audio of frames) {
          expect(audio.audio.byteLength).toBe(3200);
          yield* session.push(id, { ...audio, expressions: [] });
        }

        expect(yield* Effect.flip(session.push(id, frame()))).toMatchObject({
          reason: "full",
        });
        yield* session.finish(id);
        yield* TestClock.adjust(1000);
        expect(studio.lips).toEqual([]);
        yield* session.commit(id, turn);
        yield* delivered.await;
        expect(studio.frames).toEqual([]);
        const sent = packets(studio);
        expect(sent.length).toBeLessThan(64);
        let hops = 0;

        for (const [index, packet] of sent.entries()) {
          expect(packet).toMatchObject({
            to: call.connection,
            n: index + 1,
            hop: hops,
          });
          expect(packet.end).toBeUndefined();
          hops += Buffer.from(packet.loud, "base64").length / 5;
        }

        expect(hops).toBe(count * 10 - 1);
        yield* ready.open;
        yield* ended.await;
        expect(studio.frames).toHaveLength(count);
        const all = packets(studio);
        expect(all.at(-1)).toMatchObject({
          n: sent.length + 1,
          hop: hops,
          end: 1,
        });
        expect(all.filter(({ end }) => end === 1)).toHaveLength(1);
      })
  );
}

it.effect(
  "a single frame longer than 25 seconds plays without lips for that reply only",
  () =>
    Effect.gen(function* longFrame() {
      const { session, studio } = yield* listen();
      const id = yield* session.prepare(turn);
      const audio = new Uint8Array(25_100 * 32);
      yield* session.push(id, { ...frame(), audio });
      yield* session.finish(id);
      yield* session.commit(id, turn);
      yield* TestClock.adjust(1);
      expect(studio.frames).toHaveLength(1);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        outcome: "finished",
        playedMs: 25_100,
      });
      expect(studio.lips).toEqual([]);

      const next = yield* session.prepare(turn);
      yield* session.push(next, frame());
      yield* session.finish(next);
      yield* session.commit(next, turn);
      yield* TestClock.adjust(1);
      expect(packets(studio).at(-1)).toMatchObject({
        line: String(next),
        end: 1,
      });
    })
);

it.effect(
  "counts audio already buffered by the transport against the lead limit",
  () =>
    Effect.gen(function* buffered() {
      let queued = 100;

      const studio = recordingStudio({
        admitted: call,
        beforePlay: () =>
          studio.frames.length === 0 ? Effect.void : Effect.never,
      });

      const session = yield* Effect.gen(function* open() {
        const transport = yield* VoiceTransport;

        return yield* openCall(call, {
          ...config,
          maxPendingBatches: 300,
        }).pipe(
          Effect.provideService(VoiceTransport, {
            ...transport,
            queuedMs: () => queued,
          })
        );
      }).pipe(Effect.provide(studio.layer));

      yield* session.skipGreeting();
      const id = yield* session.prepare(turn);
      yield* session.commit(id, turn);
      yield* session.push(id, frame());
      yield* TestClock.adjust(1);
      expect(studio.frames).toHaveLength(1);

      for (let i = 0; i < 248; i += 1) {
        yield* session.push(id, frame());
      }

      expect(yield* Effect.flip(session.push(id, frame()))).toMatchObject({
        reason: "full",
      });
      queued = 0;
      yield* session.push(id, frame());
      yield* session.interrupt(id);
    })
);

it.effect(
  "hands live frames over on acceptance and preserves untimed directions across the commit",
  () =>
    Effect.gen(function* live() {
      const { studio, session } = yield* listen({
        beforePlay: () => Effect.never,
      });

      const id = yield* session.prepare(turn);
      const direction = { text: "[laughs" };
      yield* session.push(id, { ...frame(), words: [direction] });
      direction.text = "other";
      yield* session.commit(id, turn);
      yield* TestClock.adjust(1);
      expect(studio.lips).toHaveLength(1);
      yield* session.push(id, {
        ...frame(),
        words: [{ text: "softly]", startTime: 0.1, endTime: 0.2 }],
      });
      yield* TestClock.adjust(1);
      expect(studio.frames).toEqual([]);
      expect(packets(studio).at(-1)).toMatchObject({
        n: 2,
        hop: 9,
        words: [[100, 200, []]],
      });
      yield* session.interrupt(id);
      expect(studio.dropped).toEqual([id]);
      expect(studio.cleared).toEqual([]);
    })
);

it.effect("frames arriving during commit follow every prepared frame", () =>
  Effect.gen(function* handover() {
    const order: number[] = [];
    const lips = replyLips(1);

    const sender = yield* openLipSender({
      to: call.connection,
      allowed: () => true,
      send: (packet) => {
        for (const [start] of readPacket(packet).words ?? []) {
          order.push(start);
        }
      },
    });

    const accept = (startTime: number) =>
      lips.accept({
        ...frame(),
        words: [{ text: "ok", startTime, endTime: startTime + 0.1 }],
      });

    for (let i = 0; i < 6; i += 1) {
      yield* accept(i / 10);
    }

    const commit = yield* Effect.forkScoped(lips.start(sender), {
      startImmediately: true,
    });

    expect(sender.status().queued).toBe(5);
    yield* accept(0.6);
    yield* Fiber.join(commit);
    yield* lips.end;
    yield* sender.idle;
    expect(order).toEqual([0, 100, 200, 300, 400, 500, 600]);
  })
);

const singleSlot = Effect.fnUntraced(function* singleSlot(
  beforePlay: () => Effect.Effect<void> = () => Effect.void
) {
  const studio = recordingStudio({ admitted: call, beforePlay });

  const session = yield* openCall(call, {
    ...config,
    maxPendingBatches: 1,
  }).pipe(Effect.provide(studio.layer));

  yield* session.skipGreeting();
  const id = yield* session.prepare(turn);
  yield* session.push(id, frame(1));

  return { session, studio, id };
});

it.effect("playing a frame frees exactly one slot for waiting producers", () =>
  Effect.gen(function* oneSlot() {
    const barrier = yield* makeBarrier();
    let writes = 0;

    const { session, studio, id } = yield* singleSlot(() => {
      writes += 1;

      return writes === 2 ? barrier.arrive : Effect.void;
    });

    yield* session.commit(id, turn);
    yield* session.push(id, frame(2), "wait");
    yield* barrier.awaitArrival;

    const third = yield* session
      .push(id, frame(3), "wait")
      .pipe(Effect.forkScoped);

    yield* TestClock.adjust(1);
    expect(third.pollUnsafe()).toBeUndefined();
    yield* barrier.release;
    yield* Fiber.join(third);
    yield* session.finish(id);
    yield* TestClock.adjust(1);
    expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1, 2, 3]);
  })
);

for (const action of ["interrupt", "finish"] as const) {
  it.effect(
    `${action} wakes waiting producers and refuses their stale frames`,
    () =>
      Effect.gen(function* staleProducer() {
        const { session, studio, id } = yield* singleSlot();

        const producer = yield* session
          .push(id, frame(2), "wait")
          .pipe(Effect.flip, Effect.forkScoped);

        yield* TestClock.adjust(1);
        expect(producer.pollUnsafe()).toBeUndefined();
        yield* session[action](id);
        yield* TestClock.adjust(1);
        expect(producer.pollUnsafe()).toBeDefined();
        expect((yield* Fiber.join(producer)).reason).toBe("stale");
        expect(studio.frames).toEqual([]);
        expect(studio.lips).toEqual([]);
      })
  );
}

it.effect(
  "a full gate releases a waiting frame exactly once when audio advances",
  () =>
    Effect.gen(function* capacity() {
      const space = yield* Latch.make();

      const { session, studio, id } = yield* singleSlot(() => space.await);

      const producer = yield* session
        .push(id, frame(2), "wait")
        .pipe(Effect.forkScoped);

      yield* session.commit(id, turn);
      yield* TestClock.adjust(1);
      expect(producer.pollUnsafe()).toBeUndefined();
      expect(studio.lips).toHaveLength(1);
      yield* space.open;
      yield* Fiber.join(producer);
      yield* session.finish(id);
      yield* TestClock.adjust(1);
      expect(studio.frames).toHaveLength(2);
      expect(packets(studio).at(-1)?.end).toBe(1);
      expect(
        packets(studio).reduce(
          (sum, packet) => sum + Buffer.from(packet.loud, "base64").length / 5,
          0
        )
      ).toBe(19);
    })
);

for (const action of ["interrupt", "close", "fail"] as const) {
  it.effect(
    `${action} halfway through playout cuts the pending send without a terminal packet`,
    () =>
      Effect.gen(function* cut() {
        const signals: AbortSignal[] = [];
        const seen: Uint8Array[] = [];
        const started = yield* Latch.make();
        let writes = 0;

        const studio = recordingStudio({
          admitted: call,
          beforePlay: () => {
            writes += 1;

            return writes === 2 ? Effect.never : Effect.void;
          },
        });

        const session = yield* Effect.gen(function* open() {
          const avatar = yield* AvatarSink;

          return yield* openCall(call, config).pipe(
            Effect.provideService(AvatarSink, {
              ...avatar,
              lips: (id, data, signal) => {
                seen.push(data);

                if (id === 1) {
                  signals.push(signal);
                  started.openUnsafe();

                  return Promise.race<never>([]);
                }

                return Promise.resolve();
              },
            })
          );
        }).pipe(Effect.provide(studio.layer));

        yield* session.skipGreeting();
        const id = yield* session.prepare(turn);

        for (let i = 0; i < 10; i += 1) {
          yield* session.push(id, frame());
        }

        yield* session.finish(id);
        yield* session.commit(id, turn);
        yield* started.await;
        yield* TestClock.adjust(1);
        expect(studio.frames).toHaveLength(1);
        expect(signals[0]?.aborted).toBe(false);

        yield* action === "close" ? session.close() : session[action](id);

        expect(signals[0]?.aborted).toBe(true);
        yield* TestClock.adjust(600);
        expect(studio.dropped).toEqual([id]);
        expect(studio.cleared).toEqual([id]);
        const first = seen.map(readPacket);
        expect(first).toHaveLength(1);
        expect(first[0]?.end).toBeUndefined();
        expect(Option.getOrThrow(session.lastOutcome()).outcome).toBe(
          action === "fail" ? "failed" : "cut"
        );

        if (action !== "close") {
          const next = yield* session.prepare(turn);
          yield* session.commit(next, turn);
          yield* session.push(next, frame());
          yield* session.finish(next);
          yield* TestClock.adjust(1);
          const following = seen.slice(1).map(readPacket);
          expect(following[0]?.line).not.toBe(first[0]?.line);
          expect(following[0]?.n).toBe(1);
          expect(following.at(-1)?.end).toBe(1);
        }
      })
  );
}

for (const mode of ["hangs", "rejects", "throws"] as const) {
  it.effect(
    `plays every frame and keeps listening when a lip send ${mode}`,
    () =>
      Effect.gen(function* isolated() {
        const studio = recordingStudio({ admitted: call });
        const sent: Uint8Array[] = [];

        const session = yield* openCall(call, config).pipe(
          Effect.updateService(AvatarSink, (avatar) => ({
            ...avatar,
            lips: (_id, packet) => {
              sent.push(packet);

              if (mode === "hangs") {
                return Promise.race<never>([]);
              }

              const error = new Error("Send failed");

              if (mode === "rejects") {
                return Promise.reject(error);
              }

              throw error;
            },
          })),
          Effect.provide(studio.layer)
        );

        yield* session.skipGreeting();
        const id = yield* session.prepare(turn);

        for (let index = 0; index < 10; index += 1) {
          yield* session.push(id, frame());
        }

        yield* session.finish(id);
        yield* session.commit(id, turn);
        yield* TestClock.adjust(1);
        expect(sent.map(readPacket)).toMatchObject([
          { line: String(id), n: 1 },
        ]);
        expect(studio.frames).toHaveLength(10);
        expect(Option.getOrThrow(session.lastOutcome())).toEqual({
          replyId: id,
          outcome: "finished",
          playedMs: 1000,
        });
        yield* TestClock.adjust(1200);
        expect(session.status().phase).toBe("listening");
        expect(yield* session.prepare(turn)).toBe(id + 1);
      })
  );
}

it.effect("a failed transport drain cannot publish an end packet", () =>
  Effect.gen(function* drainFailure() {
    const playing = yield* Latch.make();

    const { session, studio } = yield* listen({
      beforeDrained: () =>
        playing.await.pipe(
          Effect.andThen(
            Effect.fail(new CallRefused({ reason: "disconnected" }))
          )
        ),
    });

    const id = yield* session.prepare(turn);
    yield* session.push(id, frame());
    yield* session.finish(id);
    yield* session.commit(id, turn);
    yield* TestClock.adjust(1);
    expect(studio.frames).toHaveLength(1);
    expect(studio.lips).toHaveLength(1);
    yield* playing.open;
    yield* TestClock.adjust(600);
    expect(Option.getOrThrow(session.lastOutcome()).outcome).toBe("failed");
    expect(studio.dropped).toEqual([id]);
    expect(studio.cleared).toEqual([id]);
    expect(packets(studio)).toHaveLength(1);
    expect(packets(studio)[0]?.end).toBeUndefined();
  })
);

it.effect("a closed sender leaves the committed voice intact", () =>
  Effect.gen(function* closedSender() {
    const studio = recordingStudio({ admitted: call });
    yield* Effect.gen(function* playout() {
      const avatar = yield* AvatarSink;

      const gate = replyGate(
        yield* VoiceTransport,
        avatar,
        config,
        call.connection,
        true
      );

      const sender = yield* openLipSender({
        to: call.connection,
        allowed: gate.connected,
        send: (packet, signal) => avatar.lips(1, packet, signal),
      });

      sender.close();
      expect(sender.start("1")).toBeUndefined();
      yield* gate.open(1, turn);
      yield* gate.push(1, frame());
      yield* gate.finish(1);
      yield* gate.run(1, sender);
      expect(Option.getOrThrow(gate.lastOutcome()).outcome).toBe("finished");
    }).pipe(Effect.provide(studio.layer));
    expect(studio.lips).toEqual([]);
    expect(studio.frames).toHaveLength(1);
  })
);

it.effect("unverified audio never generates lip cues", () =>
  Effect.gen(function* guest() {
    const { session, studio } = yield* listen(
      {},
      { ...call, caller: Caller.cases.Guest.make({}) }
    );

    const reply = yield* session.prepare(turn);
    yield* session.push(reply, frame());
    yield* session.finish(reply);
    yield* session.commit(reply, turn);
    yield* TestClock.adjust(1);
    expect(studio.frames).toHaveLength(1);
    expect(studio.lips).toEqual([]);
  })
);

it.effect(
  "stopping the conversation cancels the greeting before audio drains",
  () =>
    Effect.gen(function* stop() {
      const sent = yield* Latch.make();

      const studio = recordingStudio({
        admitted: call,
        output: [frame()],
        beforeDrained: () => Effect.never,
        onOutput: (kind) => {
          if (kind === "lips") {
            sent.openUnsafe();
          }
        },
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        greeting: "Ready.",
        prompt: makePrompt("Example", []),
        clock: () => "now",
        revision: () => "1",
      }).pipe(
        Effect.provideService(SttProvider, { listen: () => Stream.never }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* sent.await;
      expect(session.status().phase).toBe("greeting");
      assert.isDefined(studio.lips[0]);
      expect(studio.lips[0].replyId).toBe(1);
      yield* Fiber.interrupt(worker);
      yield* TestClock.adjust(600);
      expect(session.status().phase).toBe("closed");
      expect(studio.dropped).toEqual([1]);
      expect(packets(studio)).toHaveLength(1);
      expect(packets(studio)[0]?.end).toBeUndefined();
    })
);
