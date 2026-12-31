import { assert, expect, it } from "@effect/vitest";
import { Effect, Fiber, Latch, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";

import { openLipSender } from "../src/lip-sender.js";
import type { LipSender } from "../src/lip-sender.js";

const Packet = Schema.fromJsonString(
  Schema.Struct({
    line: Schema.String,
    n: Schema.Int,
    hop: Schema.Int,
    loud: Schema.String,
    words: Schema.optionalKey(
      Schema.Array(
        Schema.Tuple([Schema.Int, Schema.Int, Schema.Array(Schema.Unknown)])
      )
    ),
    end: Schema.optionalKey(Schema.Literal(1)),
  })
);

const read = Schema.decodeSync(Packet);

const recorder = () => {
  const packets: (typeof Packet.Type)[] = [];

  const send = (data: Uint8Array) => {
    packets.push(read(Buffer.from(data).toString()));
  };

  return { packets, send, to: "peer", allowed: () => true };
};

const speech = (count: number, frameMs = 20) => {
  const audio = new Uint8Array(
    Int16Array.from(
      { length: frameMs * 24 },
      (_, index) => 8000 * Math.sin((2 * Math.PI * index) / 48)
    ).buffer
  );

  return Array.from({ length: count }, (_, index) => {
    const ms = index * frameMs;

    return {
      audio,
      sampleRate: 24_000,
      channels: 1,
      words:
        ms % 200 === 0
          ? [{ text: "boat", startTime: ms / 1000, endTime: (ms + 200) / 1000 }]
          : [],
    };
  });
};

it.effect("nothing is sent or worked on unless allowed", () =>
  Effect.gen(function* refused() {
    const log = recorder();
    const sender = yield* openLipSender({ ...log, allowed: () => false });
    const frames = speech(20).map((frame) => ({ ...frame, sampleRate: 0 }));
    const got = yield* Stream.runCollect(sender.wrap(Stream.fromArray(frames)));
    yield* sender.idle;
    expect(got).toEqual(frames);
    expect(log.packets).toEqual([]);
    expect(sender.status()).toMatchObject({
      closed: true,
      sent: 0,
      dropped: 0,
    });
  })
);

it.live(
  "hands over ten seconds in one Node burst without starving the sender",
  () =>
    Effect.gen(function* burst() {
      for (const frameMs of [20, 40, 100]) {
        const log = recorder();
        const sender = yield* openLipSender({ ...log, ready: Effect.yieldNow });
        const frames = speech(10_000 / frameMs, frameMs);

        const got = yield* Stream.runCollect(
          sender.wrap(Stream.fromArray(frames), "burst")
        );

        expect(got.every((frame, index) => frame === frames[index])).toBe(true);
        expect(got).toHaveLength(frames.length);
        expect(log.packets.length).toBeGreaterThan(0);
        yield* sender.idle;
        expect(sender.status(), String(frameMs)).toMatchObject({
          closed: false,
          dropped: 0,
          queued: 0,
        });
        let hops = 0;
        let words = 0;

        for (const [index, packet] of log.packets.entries()) {
          expect(packet).toMatchObject({
            n: index + 1,
            hop: hops,
            line: "burst",
          });
          hops += Buffer.from(packet.loud, "base64").byteLength / 5;
          words += packet.words?.length ?? 0;
        }

        expect({ hops, words }).toEqual({ hops: 999, words: 50 });
        expect(log.packets.at(-1)?.end).toBe(1);
      }
    }).pipe(Effect.scoped)
);

const talk = Effect.fnUntraced(function* talk(
  sender: LipSender,
  name?: string
) {
  const frames = speech(20);

  const got = yield* Stream.runCollect(
    sender.wrap(Stream.fromArray(frames), name)
  );

  expect(got).toHaveLength(frames.length);
  expect(got.every((frame, index) => frame === frames[index])).toBe(true);
  yield* sender.idle;
});

it.effect("the first no ends it for the call", () =>
  Effect.gen(function* revoked() {
    const log = recorder();
    let checks = 0;

    const sender = yield* openLipSender({
      ...log,
      allowed: () => {
        checks += 1;

        return checks !== 4;
      },
    });

    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(75))));
    yield* sender.idle;
    yield* talk(sender);
    expect(log.packets).toHaveLength(1);
    expect(sender.status()).toMatchObject({ sent: 1, closed: true });
    expect(checks).toBe(4);
  })
);

it.effect("a no between the work and the send is heard", () =>
  Effect.gen(function* lastLook() {
    for (const change of ["left", "closed", "cut", "late"]) {
      const log = recorder();
      const gap = yield* Latch.make();
      const release = yield* Latch.make();
      let allowed = true;
      let arrivals = 0;

      const sender = yield* openLipSender({
        ...log,
        allowed: () => allowed,
        ready: Effect.gen(function* ready() {
          arrivals += 1;

          if (arrivals === 3) {
            yield* gap.open;
            yield* release.await;
          }
        }),
      });

      const voice = Stream.concat(Stream.fromArray(speech(75)), Stream.never);

      const speaking = yield* Effect.forkScoped(
        Stream.runDrain(sender.wrap(voice))
      );

      yield* gap.await;

      if (change === "left") {
        allowed = false;
      } else if (change === "closed") {
        sender.close();
      } else if (change === "cut") {
        yield* Fiber.interrupt(speaking);
      } else {
        yield* TestClock.adjust(501);
      }

      yield* release.open;
      yield* sender.idle;
      yield* Fiber.interrupt(speaking);
      expect(arrivals, change).toBe(3);
      expect(log.packets, change).toHaveLength(2);
      expect(sender.status(), change).toMatchObject({
        sent: 2,
        closed: change === "left" || change === "closed",
        dropped: change === "late" ? 1 : 0,
      });
    }
  })
);

const blocked = () => Promise.race<never>([]);

it.effect("a send gets only the time that is left", () =>
  Effect.gen(function* remaining() {
    const preparing = yield* Latch.make();
    const ready = yield* Latch.make();
    const started = yield* Latch.make();
    const signals: AbortSignal[] = [];

    const sender = yield* openLipSender(
      {
        ...recorder(),
        ready: Effect.andThen(preparing.open, ready.await),
        send: (_data, signal) => {
          signals.push(signal);
          started.openUnsafe();

          return blocked();
        },
      },
      { lateMs: 200 }
    );

    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(10))));
    yield* preparing.await;
    yield* TestClock.adjust(75);
    yield* ready.open;
    yield* started.await;
    yield* TestClock.adjust(124);
    expect(signals[0]?.aborted).toBe(false);
    yield* TestClock.adjust(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(sender.status()).toMatchObject({ sent: 0, dropped: 1 });
  })
);

it.effect("if the sender cannot start the voice is handed back untouched", () =>
  Effect.gen(function* cannotStart() {
    const log = recorder();
    const sender = yield* openLipSender(log);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const source = Stream.fromArray(speech(1));
      expect(sender.status().closed).toBe(false);
      expect(sender.wrap(source, "")).toBe(source);
      expect(yield* Stream.runCollect(source)).toHaveLength(1);
    }

    expect(sender.status()).toMatchObject({ closed: true, dropped: 3 });
    expect(log.packets).toEqual([]);
  })
);

it.effect("a reply can be given its name", () =>
  Effect.gen(function* named() {
    const log = recorder();
    const sender = yield* openLipSender(log);
    const frames = Stream.fromArray(speech(5));
    expect(sender.wrap(frames, "x".repeat(17))).toBe(frames);
    expect(sender.status().failed).toBe(1);
    yield* talk(sender, "reply_7f3a");
    expect(log.packets.at(-1)).toMatchObject({ line: "reply_7f3a", end: 1 });
    expect(sender.status().failed).toBe(0);
  })
);

it.effect("a permission question that breaks sends nothing", () =>
  Effect.gen(function* unavailable() {
    const log = recorder();

    const sender = yield* openLipSender({
      ...log,
      allowed: () => {
        throw new Error("Unavailable");
      },
    });

    yield* talk(sender);
    expect(log.packets).toEqual([]);
    expect(sender.status().dropped).toBe(1);
  })
);

it.effect("closing throws away what has not gone", () =>
  Effect.gen(function* close() {
    const log = recorder();
    const unused = yield* openLipSender(log);
    unused.close();
    const started = yield* Latch.make();
    const signals: AbortSignal[] = [];

    const sender = yield* openLipSender({
      ...log,
      send: (packet, signal) => {
        log.send(packet);
        signals.push(signal);
        started.openUnsafe();

        return blocked();
      },
    });

    const frames = speech(60);
    const got = yield* Stream.runCollect(sender.wrap(Stream.fromArray(frames)));
    yield* started.await;
    expect(sender.status().queued).toBeGreaterThan(0);
    sender.close();
    sender.close();
    yield* talk(sender);
    expect(got).toEqual(frames);
    expect(log.packets).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(sender.status()).toMatchObject({ closed: true, queued: 0 });
  })
);

it.effect("a reply that is cut off stops there", () =>
  Effect.gen(function* interrupted() {
    const log = recorder();
    const sender = yield* openLipSender(log);
    let finished = 0;

    const voice = Stream.fromArray(speech(40)).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          finished += 1;
        })
      )
    );

    const got = yield* sender
      .wrap(voice, "cut")
      .pipe(Stream.take(12), Stream.runCollect);

    yield* sender.idle;
    expect(got).toHaveLength(12);
    expect(finished).toBe(1);
    expect(log.packets).toEqual([]);
    yield* talk(sender, "next");
    expect(log.packets.every(({ line }) => line === "next")).toBe(true);
    expect(log.packets.at(-1)?.end).toBe(1);
    expect(sender.status().dropped).toBe(0);
  })
);

it.effect("the voice never waits and a stuck line ends it", () =>
  Effect.gen(function* stuck() {
    for (const send of [
      blocked,
      () => Promise.reject(new Error("Unavailable")),
    ]) {
      const sender = yield* openLipSender(
        { ...recorder(), send },
        { waitMs: 30 }
      );

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const frames = speech(20);

        const got = yield* Stream.runCollect(
          sender.wrap(Stream.fromArray(frames))
        );

        expect(got).toHaveLength(20);
        yield* TestClock.adjust(31);
        yield* sender.idle;
      }

      expect(sender.status()).toMatchObject({
        closed: true,
        dropped: 3,
        sent: 0,
      });
    }
  })
);

it.effect("what is late is dropped without catching up", () =>
  Effect.gen(function* late() {
    const log = recorder();
    const held = yield* Latch.make();
    const ready = yield* Latch.make();

    const sender = yield* openLipSender({
      ...log,
      ready: Effect.andThen(held.open, ready.await),
    });

    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(30)), "late"));
    yield* held.await;
    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(5)), "queued"));
    yield* TestClock.adjust(501);
    yield* ready.open;
    yield* sender.idle;
    expect(log.packets).toEqual([]);
    expect(sender.status().failed).toBe(2);
    yield* talk(sender, "fresh");
    expect(log.packets.at(-1)).toMatchObject({ line: "fresh", end: 1 });
    expect(sender.status()).toMatchObject({ dropped: 2, failed: 0 });
  })
);

it.effect("the line of waiting frames has an end", () =>
  Effect.gen(function* bounded() {
    const log = recorder();
    const sender = yield* openLipSender(log, { capacity: 10 });
    let longest = 0;

    const source = Stream.fromArray(speech(40)).pipe(
      Stream.tap(() =>
        Effect.sync(() => {
          longest = Math.max(longest, sender.status().queued);
        })
      )
    );

    yield* Stream.runDrain(sender.wrap(source));
    yield* sender.idle;
    expect(longest).toBe(10);
    expect(sender.status()).toMatchObject({ dropped: 1, sent: 0, queued: 0 });
    expect(log.packets).toEqual([]);
  })
);

it.effect("a voice whose clock starts again is dropped", () =>
  Effect.gen(function* restarted() {
    const log = recorder();
    const sender = yield* openLipSender(log);
    const frames = speech(100);

    for (const { words } of frames) {
      for (const word of words) {
        if (word.startTime > 1.5) {
          word.startTime %= 1.5;
          word.endTime %= 1.5;
        }
      }
    }

    const got = yield* Stream.runCollect(sender.wrap(Stream.fromArray(frames)));
    yield* sender.idle;
    expect(got).toHaveLength(100);
    expect(sender.status()).toMatchObject({ dropped: 1, closed: false });
    expect(log.packets.some(({ end }) => end === 1)).toBe(false);
    expect(
      log.packets
        .flatMap(({ words }) => words ?? [])
        .every(([, end]) => end <= 1600)
    ).toBe(true);
  })
);

it.effect(
  "cut silences a reply during playout after its final synthesis frame",
  () =>
    Effect.gen(function* bargeIn() {
      const log = recorder();
      const sender = yield* openLipSender({ ...log, ready: Effect.sleep(40) });
      const drained = yield* Latch.make();

      const consumer = yield* sender
        .wrap(Stream.fromArray(speech(90)), "old")
        .pipe(
          Stream.runDrain,
          Effect.andThen(drained.open),
          Effect.andThen(Effect.never),
          Effect.forkScoped
        );

      yield* drained.await;
      yield* TestClock.adjust(10);
      yield* Fiber.interrupt(consumer);
      expect(sender.status().queued).toBeGreaterThan(0);
      expect(log.packets).toEqual([]);
      sender.cut("old");
      const queuedAtCut = sender.status().queued;
      yield* TestClock.adjust(500);
      yield* sender.idle;
      expect(log.packets).toEqual([]);
      expect(queuedAtCut).toBe(0);
      expect(sender.status()).toEqual({
        closed: false,
        dropped: 0,
        failed: 0,
        queued: 0,
        sent: 0,
      });
    })
);

it.effect("cut aborts only the named send and preserves queued replies", () =>
  Effect.gen(function* inFlight() {
    const log = recorder();
    const started = yield* Latch.make();
    const signals: AbortSignal[] = [];

    const sender = yield* openLipSender({
      ...log,
      send: (data, signal) => {
        log.send(data);

        if (log.packets.at(-1)?.line === "old") {
          signals.push(signal);
          started.openUnsafe();

          return blocked();
        }

        return Promise.resolve();
      },
    });

    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(60)), "old"));
    yield* started.await;
    yield* Stream.runDrain(sender.wrap(Stream.fromArray(speech(10)), "next"));
    sender.cut("unknown");
    expect(signals[0]?.aborted).toBe(false);
    sender.cut("old");
    sender.cut("old");
    expect(signals[0]?.aborted).toBe(true);
    yield* sender.idle;
    expect(signals).toHaveLength(1);
    expect(log.packets.slice(1).every(({ line }) => line === "next")).toBe(
      true
    );
    expect(log.packets.at(-1)).toMatchObject({ line: "next", n: 1, end: 1 });
    expect(sender.status()).toMatchObject({
      closed: false,
      dropped: 0,
      failed: 0,
      queued: 0,
    });
  })
);

it.effect(
  "direct frames and wrapped frames share the same line, queue and cut",
  () =>
    Effect.gen(function* direct() {
      const log = recorder();
      const sender = yield* openLipSender(log);
      const frames = speech(20);
      const next = sender.start("direct");
      assert.isDefined(next);

      for (const frame of frames) {
        yield* next.hand(frame);
      }

      yield* next.end;
      yield* next.end;
      yield* sender.idle;
      const delivered = log.packets.splice(0);
      expect(delivered.at(-1)).toMatchObject({ line: "direct", end: 1 });

      yield* talk(sender, "wrapped");
      expect(delivered.map(({ line, ...packet }) => packet)).toEqual(
        log.packets.map(({ line, ...packet }) => packet)
      );

      expect(sender.start("")).toBeUndefined();
      expect(sender.status()).toMatchObject({ failed: 1, dropped: 1 });
      const cut = sender.start("cut");
      assert.isDefined(cut);
      expect(sender.start(cut.name)).toBeUndefined();

      for (const frame of frames) {
        yield* cut.hand(frame);
      }

      sender.cut(cut.name);

      for (const frame of frames) {
        yield* cut.hand(frame);
        yield* next.hand(frame);
      }

      yield* cut.end;
      yield* sender.idle;
      expect(log.packets.every(({ line }) => line === "wrapped")).toBe(true);
      expect(sender.status()).toMatchObject({
        failed: 1,
        dropped: 1,
        closed: false,
      });
    })
);

it.live(
  "a committed burst under 25 seconds fits the follower's 64 packet inbox",
  () =>
    Effect.gen(function* backlog() {
      for (const frameMs of [10, 12, 20, 40, 100]) {
        const log = recorder();
        const sender = yield* openLipSender(log);
        const input = sender.start("burst");
        assert.isDefined(input);
        const frames = speech(Math.floor(24_990 / frameMs), frameMs);

        for (const frame of frames) {
          yield* input.hand(frame);
        }

        yield* input.end;
        yield* sender.idle;
        expect(sender.status().dropped).toBe(0);
        expect(log.packets.length, String(frameMs)).toBeLessThanOrEqual(64);
        expect(log.packets.at(-1)).toMatchObject({ line: "burst", end: 1 });

        const hops = log.packets.reduce(
          (sum, packet) => sum + Buffer.from(packet.loud, "base64").length / 5,
          0
        );

        expect(hops).toBe(Math.floor((frames.length * frameMs) / 10) - 1);
      }
    }).pipe(Effect.scoped)
);

it.effect(
  "a live frame goes out without waiting for more frames or an end",
  () =>
    Effect.gen(function* liveFrame() {
      const log = recorder();
      const sender = yield* openLipSender(log);
      const input = sender.start("live");
      assert.isDefined(input);

      for (const frame of speech(1)) {
        yield* input.hand(frame);
      }

      yield* sender.idle;
      expect(log.packets).toHaveLength(1);
      expect(log.packets[0]).toMatchObject({ line: "live", n: 1, hop: 0 });
      expect(log.packets[0]?.end).toBeUndefined();
      sender.cut(input.name);
      yield* sender.idle;
      expect(log.packets).toHaveLength(1);
    })
);
