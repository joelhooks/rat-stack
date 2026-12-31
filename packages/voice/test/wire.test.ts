import { expect, it } from "@effect/vitest";
import { AudioFrame, AudioSource, LocalAudioTrack } from "@livekit/rtc-node";
import { Deferred, Effect, Fiber, Stream } from "effect";

import { elevenLabs, flux } from "../src/livekit.js";
import { config } from "./fixture.js";
import { speechWire, tone } from "./wire.js";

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
  "holds identical Flux updates until the speaker adds new words and drains the private stream",
  () =>
    Effect.gen(function* updates() {
      const wire = yield* speechWire;

      const source = yield* Effect.acquireRelease(
        Effect.sync(() => new AudioSource(16_000, 1)),
        (audio) => Effect.promise(() => audio.close())
      );

      const track = yield* Effect.acquireRelease(
        Effect.sync(() => LocalAudioTrack.createAudioTrack("audio", source)),
        (audio) => Effect.promise(() => audio.close(false))
      );

      const result = yield* flux(track, wire.options)
        .listen(config.stt)
        .pipe(
          Stream.takeUntil(({ event }) => event === "final"),
          Stream.runCollect,
          Effect.forkScoped
        );

      const pump = yield* Effect.promise(() =>
        source.captureFrame(new AudioFrame(tone(1600, 440), 16_000, 1, 1600))
      ).pipe(Effect.delay(100), Effect.forever, Effect.forkScoped);

      yield* wire.spoken;
      yield* Fiber.interrupt(pump);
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
