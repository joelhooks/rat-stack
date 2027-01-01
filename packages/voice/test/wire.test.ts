import { expect, it } from "@effect/vitest";
import {
  createTimedString,
  DEFAULT_API_CONNECT_OPTIONS,
} from "@livekit/agents";
import { AudioFrame, AudioSource, LocalAudioTrack } from "@livekit/rtc-node";
import { Deferred, Effect, Fiber, Schedule, Stream } from "effect";
import { TestClock } from "effect/testing";

import { converse } from "../src/conversation.js";
import { heardText } from "../src/history.js";
import {
  CallRefused,
  makePrompt,
  openCall,
  SttProvider,
} from "../src/index.js";
import { lipLine } from "../src/lip-line.js";
import { elevenLabs, flux } from "../src/livekit.js";
import { speechWords } from "../src/speech-words.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config } from "./fixture.js";
import { readPacket } from "./lip-packet.js";
import { speechWire, tone } from "./wire.js";

const splitDialogue = Effect.gen(function* splitDialogue() {
  const wire = yield* speechWire;
  wire.sendDialogueNext([
    [100],
    [700, "First second thr"],
    [350, "ee [lau"],
    [100],
    [500, "ghs] four."],
  ]);

  return yield* elevenLabs(wire.options)
    .synthesize(config.tts, Stream.succeed("First second three [laughs] four."))
    .pipe(Stream.runCollect);
});

it.live("cut history follows the dialogue clock across alignment resets", () =>
  Effect.gen(function* history() {
    const frames = yield* splitDialogue;
    const words = frames.flatMap((frame) => frame.words);

    const heard = (playedMs: number) =>
      heardText(
        { id: 1, captions: "First second three four.", words },
        { replyId: 1, outcome: "cut", playedMs }
      );

    expect(heard(949)).toBe("First second");
    expect(heard(950)).toBe("First second three");
    expect(heard(1649)).toBe("First second three");
    expect(heard(1650)).toBe("First second three four.");
  })
);

it.live(
  "Lip Kit 4 reaches the final cue across dialogue alignment resets",
  () =>
    Effect.gen(function* lips() {
      const frames = yield* splitDialogue;

      const packets = [...lipLine().messages([...frames, null], "peer")].map(
        readPacket
      );

      const cues = packets.flatMap((packet) => packet.words ?? []);

      expect(cues.map(([start, end]) => [start, end])).toEqual([
        [0, 300],
        [300, 650],
        [650, 950],
        [950, 1400],
        [1400, 1650],
      ]);
      expect(cues[3]?.[2]).toEqual([]);
      expect(cues[4]?.[2].length).toBeGreaterThan(0);
      expect(packets.at(-1)?.end).toBe(1);
    })
);

const localTrack = Effect.gen(function* localTrack() {
  const source = yield* Effect.acquireRelease(
    Effect.sync(() => new AudioSource(16_000, 1)),
    (audio) => Effect.promise(() => audio.close())
  );

  const track = yield* Effect.acquireRelease(
    Effect.sync(() => LocalAudioTrack.createAudioTrack("audio", source)),
    (audio) => Effect.promise(() => audio.close(false))
  );

  const pump = Effect.promise(() =>
    source.captureFrame(new AudioFrame(tone(1600, 440), 16_000, 1, 1600))
  ).pipe(Effect.delay(100), Effect.forever, Effect.forkScoped);

  return { track, pump };
});

it.live("a cut closes the speech socket while its upgrade is pending", () =>
  Effect.gen(function* pendingCut() {
    const wire = yield* speechWire;
    wire.holdUpgrade();

    const reply = yield* elevenLabs(wire.options)
      .synthesize(config.tts, Stream.succeed("OK."))
      .pipe(Stream.runDrain, Effect.forkScoped);

    yield* wire.opening;
    yield* Fiber.interrupt(reply);
    expect(yield* wire.abandoned.pipe(Effect.timeout(1000))).toBe(true);
  })
);

for (const provider of ["synthesis", "recognition"]) {
  it.effect(
    `a stalled ${provider} handshake fails at the SDK connection deadline`,
    () =>
      Effect.gen(function* stalled() {
        const wire = yield* speechWire;
        wire.holdUpgrade();

        const stream =
          provider === "synthesis"
            ? Stream.runDrain(
                elevenLabs(wire.options).synthesize(
                  config.tts,
                  Stream.succeed("OK.")
                )
              )
            : Stream.runDrain(
                flux((yield* localTrack).track, wire.options).listen(config.stt)
              );

        const result = yield* stream.pipe(Effect.flip, Effect.forkScoped);
        yield* wire.opening;
        yield* TestClock.adjust(DEFAULT_API_CONNECT_OPTIONS.timeoutMs - 1);
        expect(result.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        expect(result.pollUnsafe()).toBeDefined();
        expect((yield* Fiber.join(result)).reason).toBe(provider);
        expect(yield* wire.abandoned).toBe(true);
      })
  );
}

it.live(
  "cutting the speech plugin cancels the running model and closes its socket",
  () =>
    Effect.gen(function* cut() {
      const wire = yield* speechWire;
      const started = yield* Deferred.make<boolean>();
      const stopped = yield* Deferred.make<boolean>();

      const text = Stream.never.pipe(
        Stream.onStart(Deferred.succeed(started, true)),
        Stream.ensuring(Deferred.succeed(stopped, true))
      );

      const reply = yield* elevenLabs(wire.options)
        .synthesize(config.tts, text)
        .pipe(Stream.runDrain, Effect.forkScoped);

      yield* Deferred.await(started);
      yield* Fiber.interrupt(reply);
      yield* wire.synthesisClosed;
      expect(yield* Deferred.await(stopped)).toBe(true);
    })
);

it.live(
  "a model failure closes the speech socket without playing the buffered text",
  () =>
    Effect.gen(function* failedInput() {
      const wire = yield* speechWire;

      const text = Stream.concat(
        Stream.succeed("OK."),
        Stream.fail(new CallRefused({ reason: "model" }))
      );

      const audio: Uint8Array[] = [];

      const failure = yield* elevenLabs(wire.options)
        .synthesize(config.tts, text)
        .pipe(
          Stream.runForEach((frame) =>
            Effect.sync(() => audio.push(frame.audio))
          ),
          Effect.flip
        );

      yield* wire.synthesisClosed;
      expect(failure.reason).toBe("model");
      expect(audio).toHaveLength(0);
    })
);

it.live(
  "holds identical Flux updates until the speaker adds new words and drains the private stream",
  () =>
    Effect.gen(function* updates() {
      const wire = yield* speechWire;

      const { track, pump } = yield* localTrack;

      const result = yield* flux(track, wire.options)
        .listen(config.stt)
        .pipe(
          Stream.takeUntil(({ event }) => event === "final"),
          Stream.runCollect,
          Effect.forkScoped
        );

      const pumping = yield* pump;

      yield* wire.spoken;
      yield* Fiber.interrupt(pumping);
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EagerEndOfTurn", "Test.");
      yield* wire.send("Update", "Test.");
      yield* wire.send("Update", "Test.");
      yield* wire.send("TurnResumed", "Test again.");
      yield* wire.send("EndOfTurn", "Test again.");
      const final = yield* wire.closeRequested;
      expect(result.pollUnsafe()).toBeUndefined();
      final.close(1000);
      const events = yield* Fiber.join(result);
      expect(events.map(({ event }) => event)).toEqual([
        "resumed",
        "eager",
        "interim",
        "interim",
        "resumed",
        "final",
      ]);
      expect(wire.requests[0]?.get("mip_opt_out")).toBe("true");
      expect(wire.state().closeRequests).toBe(1);
      expect(yield* wire.closed).toBe(1000);
    })
);

it.live(
  "stopping the worker clears playout and closes the session before Flux finishes draining",
  () =>
    Effect.gen(function* drain() {
      const wire = yield* speechWire;
      const { track, pump } = yield* localTrack;
      const playing = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        beforeDrained: () =>
          Deferred.succeed(playing, true).pipe(Effect.andThen(Effect.never)),
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        greeting: "Ready.",
        revision: () => "1",
        clock: () => "now",
        prompt: makePrompt("Example", []),
      }).pipe(
        Effect.provideService(SttProvider, flux(track, wire.options)),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* pump;
      yield* wire.spoken;
      yield* Deferred.await(playing);
      const stopping = yield* Effect.forkScoped(Fiber.interrupt(worker));
      const peer = yield* wire.closeRequested;
      yield* Effect.sync(session.status).pipe(
        Effect.repeat({
          until: (state) => state.phase === "closed",
          schedule: Schedule.spaced(5),
        }),
        Effect.timeoutOption(1000)
      );
      const { phase } = session.status();
      const cleared = [...studio.cleared];
      peer.close(1000);
      yield* Fiber.join(stopping);
      expect(phase).toBe("closed");
      expect(cleared).toEqual([1]);
      expect(yield* wire.closed).toBe(1000);
    })
);

it("the speech plugin preserves a direction without word times", () => {
  const words = speechWords([
    createTimedString({ text: "[laughs]" }),
    createTimedString({ text: "OK.", startTime: 0, endTime: 0.12 }),
  ]);

  expect(words).toStrictEqual([
    { text: "[laughs]" },
    { text: "OK.", startTime: 0, endTime: 0.12 },
  ]);
});

it.live(
  "receives aligned mono PCM from the Dialogue WebSocket with logging disabled",
  () =>
    Effect.gen(function* dialogue() {
      const wire = yield* speechWire;

      const frames = yield* Stream.runCollect(
        elevenLabs(wire.options).synthesize(config.tts, Stream.succeed("OK."))
      );

      yield* wire.synthesisClosed;
      expect(frames.map((frame) => frame.audio.byteLength / 2)).toEqual(
        Array.from({ length: 8 }, () => 1600)
      );
      expect(
        frames.every(
          (frame) => frame.channels === 1 && frame.sampleRate === 16_000
        )
      ).toBe(true);
      expect(frames.flatMap((frame) => frame.words)).toEqual([
        { text: "OK.", startTime: 0, endTime: 0.12 },
      ]);
      expect(wire.settings).toEqual([{ stability: 0.5 }]);
      expect(wire.requests.map((params) => Object.fromEntries(params))).toEqual(
        [
          expect.objectContaining({
            model_id: "eleven_v4_turbo",
            enable_logging: "false",
            sync_alignment: "true",
            output_format: "pcm_16000",
          }),
        ]
      );
    })
);
