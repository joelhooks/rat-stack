import { expect, it } from "@effect/vitest";
import { makeBarrier } from "@rat-stack/spec";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import { batch, listen, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";

it.effect("still rejects incomplete PCM frames regardless of word timing", () =>
  Effect.gen(function* invalidAudio() {
    const { session, studio } = yield* listen();
    const id = yield* session.prepare(turn);
    const words = [{ text: "Hi", startTime: 0.2, endTime: 0.1 }];

    for (const audio of [new Uint8Array(0), Uint8Array.of(1)]) {
      expect(
        yield* Effect.flip(session.push(id, { ...batch(1), audio, words }))
      ).toMatchObject({ reason: "invalid" });
    }

    yield* session.push(id, { ...batch(2), words });
    yield* session.finish(id);
    yield* session.commit(id, turn);
    yield* TestClock.adjust(1);
    expect(studio.frames.map(({ audio }) => audio[0])).toEqual([2]);
    expect(
      studio.lips.flatMap(({ packet }) => readPacket(packet).words ?? [])
    ).toEqual([]);
  })
);

it.effect(
  "retains every prepared batch until a delayed final transcript authorizes playout",
  () =>
    Effect.gen(function* delayed() {
      const { session, studio } = yield* listen();
      const id = yield* session.prepare(turn);
      const sequence = Array.from({ length: 33 }, (_, n) => n + 1);

      for (const index of sequence) {
        const payload = batch(index);
        yield* session.push(id, payload);
        payload.audio.fill(0);
      }

      yield* session.finish(id);
      yield* TestClock.adjust(650);
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
        "listening",
        "thinking",
      ]);
      yield* session.commit(id, { ...turn, text: "  CHECK the  forecast " });
      yield* TestClock.adjust(1);
      expect(studio.frames.map(({ audio }) => audio[0])).toEqual(sequence);
      const packets = studio.lips.map(({ packet }) => readPacket(packet));
      expect(packets[0]).toMatchObject({ line: String(id), n: 1, hop: 0 });
      expect(packets.at(-1)?.end).toBe(1);
      expect(
        packets.reduce(
          (hops, packet) =>
            hops + Buffer.from(packet.loud, "base64").length / 5,
          0
        )
      ).toBe(sequence.length * 2 - 1);
      expect(studio.affects.map(({ packet }) => packet.n)).toEqual([
        ...sequence,
        34,
        35,
        36,
        37,
      ]);
      expect(session.status().phase).toBe("listening");
    })
);

it.effect("never authorizes a command with a prepared question", () =>
  Effect.gen(function* question() {
    const { session, studio } = yield* listen();
    const id = yield* session.prepare({ ...turn, text: "Cancel it?" });
    yield* session.push(id, batch(1));
    expect(
      yield* Effect.flip(session.commit(id, { ...turn, text: "Cancel it!" }))
    ).toMatchObject({ reason: "mismatch" });
    yield* TestClock.adjust(1);
    expect(studio.frames).toEqual([]);
    expect(studio.lips).toEqual([]);
    expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
      "listening",
      "thinking",
      "listening",
    ]);
    expect(session.status().phase).toBe("listening");
  })
);

it.effect(
  "rejects producers after finish even while the queue still has pending media",
  () =>
    Effect.gen(function* finished() {
      const { session, studio } = yield* listen();
      const id = yield* session.prepare(turn);
      yield* session.push(id, batch(1));
      yield* session.finish(id);
      expect(yield* Effect.flip(session.push(id, batch(2)))).toMatchObject({
        reason: "stale",
      });
      yield* session.commit(id, turn);
      yield* TestClock.adjust(1);
      expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1]);
      expect(session.status().phase).toBe("listening");
    })
);

it.effect(
  "discards an unscheduled generation and refuses a stale producer and a changed final turn",
  () =>
    Effect.gen(function* cancel() {
      const { session, studio } = yield* listen();
      const id = yield* session.prepare(turn);
      yield* session.push(id, batch(1));
      yield* session.interrupt(id);
      const next = yield* session.prepare(turn);
      yield* session.push(next, batch(2));
      expect(yield* session.fail(id)).toBe(false);
      expect(session.status()).toMatchObject({
        replyId: next,
        phase: "prepared",
      });
      expect(yield* Effect.flip(session.push(id, batch(3)))).toMatchObject({
        reason: "stale",
      });
      expect(yield* Effect.flip(session.commit(id, turn))).toMatchObject({
        reason: "stale",
      });
      expect(
        yield* Effect.flip(
          session.commit(next, { ...turn, text: "Check the forecast tomorrow" })
        )
      ).toMatchObject({ reason: "mismatch" });
      yield* TestClock.adjust(1000);
      expect(session.status().phase).toBe("listening");
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
        "listening",
        "thinking",
        "listening",
        "thinking",
        "listening",
      ]);
    })
);

it.effect(
  "cuts the playing reply before a delayed transport can overtake its successor",
  () =>
    Effect.gen(function* late() {
      const barrier = yield* makeBarrier();
      let count = 0;

      const { session, studio } = yield* listen({
        beforePlay: (id) => {
          count += 1;

          return id === 1 && count === 2
            ? Effect.uninterruptible(barrier.arrive)
            : Effect.void;
        },
      });

      const id = yield* session.prepare(turn);
      yield* session.push(id, batch(1));
      yield* session.push(id, batch(2));
      yield* session.push(id, batch(3));
      yield* session.commit(id, turn);
      yield* barrier.awaitArrival;
      yield* session.interrupt(id);
      const atCut = studio.lips.length;
      const next = yield* session.prepare(turn);
      yield* session.push(next, batch(4));
      yield* session.commit(next, turn);
      yield* TestClock.adjust(1);
      expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1, 4]);
      yield* session.interrupt(id);
      yield* barrier.release;
      yield* session.push(next, batch(5));
      yield* session.finish(next);
      yield* TestClock.adjust(1);
      expect(studio.cleared).toEqual([id]);
      expect(studio.dropped).toEqual([id]);
      expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1, 4, 5]);

      const packets = studio.lips
        .slice(atCut)
        .map(({ packet }) => readPacket(packet));

      expect(packets.every(({ line }) => line === String(next))).toBe(true);
      expect(packets[0]?.n).toBe(1);
      expect(packets.at(-1)?.end).toBe(1);
      expect(
        studio.affects.map(({ replyId, packet }) => [
          replyId,
          packet.n,
          packet.kind,
        ])
      ).toEqual([
        [0, 1, "listening"],
        [1, 2, "thinking"],
        [1, 3, "speaking"],
        [1, 4, "laugh"],
        [1, 5, "barge_in"],
        [1, 6, "listening"],
        [2, 7, "thinking"],
        [2, 8, "speaking"],
        [2, 9, "laugh"],
        [2, 10, "laugh"],
        [2, 11, "listening"],
      ]);
    })
);

it.effect(
  "rejects overflow explicitly and drops outstanding work at disconnect",
  () =>
    Effect.gen(function* disconnected() {
      const { session, studio } = yield* listen({
        beforePlay: () => Effect.sleep(10),
      });

      const id = yield* session.prepare(turn);

      for (let n = 0; n < 64; n += 1) {
        yield* session.push(id, batch(n));
      }

      expect(yield* Effect.flip(session.push(id, batch(65)))).toMatchObject({
        reason: "full",
      });
      yield* session.commit(id, turn);
      studio.disconnect();
      yield* TestClock.adjust(20);
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
        "listening",
        "thinking",
      ]);
      expect(session.status().phase).toBe("closed");
      yield* session.close();
    })
);
