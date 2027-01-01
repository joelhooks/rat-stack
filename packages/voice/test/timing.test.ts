import { expect, it } from "@effect/vitest";
import { AudioFrame, AudioSource, LocalAudioTrack } from "@livekit/rtc-node";
import { Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { Transcript } from "../src/contracts.js";
import { converse } from "../src/conversation.js";
import {
  CallRefused,
  LlmProvider,
  makePrompt,
  openCall,
  SttProvider,
  TimingEvent,
  TtsProvider,
  VoiceTiming,
  voiceTiming,
} from "../src/index.js";
import type { VoiceTimingRecorder } from "../src/index.js";
import { elevenLabs, flux } from "../src/livekit.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config } from "./fixture.js";
import { spokenLines } from "./spoken.js";
import { speechWire, tone } from "./wire.js";

const isTimingEvent = Schema.is(TimingEvent);

const isNonNegativeInt = Schema.is(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

const isBoolean = Schema.is(Schema.Boolean);

const conversation = {
  greeting: "Ready.",
  revision: () => "1",
  clock: () => "now",
  prompt: makePrompt("Example", []),
};

it.effect(
  "emits greeting, recognition, model and voice timestamps on one monotonic clock",
  () =>
    Effect.gen(function* fullTurnTiming() {
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const { listen, say } = yield* spokenLines;
      const reached = yield* Queue.unbounded<"text" | "drain" | "request">();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        beforeDrained: (id) =>
          id === 1
            ? Effect.andThen(Queue.offer(reached, "drain"), Effect.sleep(120))
            : Effect.void,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      const work = Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, {
          ...conversation,
          modelIdleTimeoutMs: 500,
        }).pipe(
          Effect.provideService(SttProvider, {
            listen,
          }),
          Effect.provideService(LlmProvider, {
            generate: () =>
              Stream.fromEffect(
                Queue.offer(reached, "request").pipe(
                  Effect.andThen(Effect.sleep(45)),
                  Effect.as("Answer.")
                )
              ),
          }),
          Effect.provideService(TtsProvider, {
            synthesize: (_, text) =>
              Stream.unwrap(
                Effect.gen(function* synthesize() {
                  const first = yield* Stream.runCollect(text);

                  if (first.length === 0) {
                    return Stream.empty;
                  }

                  yield* Queue.offer(reached, "text");

                  return Stream.fromEffect(
                    Effect.delay(Effect.succeed({ ...batch(1), words: [] }), 30)
                  );
                })
              ),
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(reached)).toBe("text");
        yield* TestClock.adjust(30);
        expect(yield* Queue.take(reached)).toBe("drain");
        yield* TestClock.adjust(120);
        expect(yield* Queue.take(listening)).toBe(1);

        yield* TestClock.adjust(100);
        yield* say({ event: "resumed", text: "" });
        yield* TestClock.adjust(60);
        yield* say({ event: "interim", text: "Hey" });
        yield* TestClock.adjust(90);
        yield* say({ event: "eager", text: "Hey there." });
        expect(yield* Queue.take(reached)).toBe("request");
        yield* TestClock.adjust(45);
        expect(yield* Queue.take(reached)).toBe("text");
        yield* TestClock.adjust(105);
        yield* say({ event: "final", text: "Hey there." });
        expect(yield* Queue.take(listening)).toBe(2);
        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);
            })
          )
        )
      );

      yield* work;

      expect(events.every(isTimingEvent)).toBe(true);

      const greeting = events.find((e) => e.kind === "greeting");
      expect(greeting).toEqual({
        kind: "greeting",
        greetingStartMs: 30,
        greetingEndMs: 150,
      });

      const recognition = events.find((e) => e.kind === "recognition");
      expect(recognition).toEqual({
        kind: "recognition",
        speechStartMs: 250,
        firstTextMs: 310,
        eagerMs: 400,
        finalMs: 550,
        eager: true,
      });

      const model = events.find((e) => e.kind === "model");
      expect(model).toEqual({
        kind: "model",
        replyId: 2,
        eager: true,
        modelRequestMs: 400,
        modelFirstWordMs: 445,
      });

      const replyVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      expect(replyVoice).toEqual({
        kind: "voice",
        replyId: 2,
        eager: true,
        ttsFirstTextMs: 445,
        ttsFirstAudioMs: 475,
        ttsFirstFrameMs: 550,
      });
    })
);

it.effect(
  "logs recognition timing even when a final produces no answer (empty, punctuation-only, or hang-up during greeting)",
  () =>
    Effect.gen(function* unansweredFinals() {
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const { listen, say } = yield* spokenLines;
      const greetingDrain = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        beforeDrained: (id) =>
          id === 1 ? Effect.asVoid(Deferred.await(greetingDrain)) : Effect.void,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, conversation).pipe(
          Effect.provideService(SttProvider, {
            listen,
          }),
          Effect.provideService(LlmProvider, {
            generate: () => Stream.succeed("Should not run."),
          }),
          Effect.forkScoped
        );

        yield* TestClock.adjust(20);
        yield* say({ event: "resumed", text: "" });
        yield* TestClock.adjust(15);
        yield* say({ event: "final", text: "..." });
        yield* TestClock.adjust(10);

        yield* Deferred.succeed(greetingDrain, true);
        expect(yield* Queue.take(listening)).toBe(1);

        yield* TestClock.adjust(40);
        yield* say({ event: "resumed", text: "" });
        yield* TestClock.adjust(30);
        yield* say({ event: "final", text: "" });
        yield* TestClock.adjust(10);

        yield* TestClock.adjust(50);
        yield* say({ event: "resumed", text: "" });
        yield* TestClock.adjust(25);
        yield* say({ event: "interim", text: "." });
        yield* TestClock.adjust(20);
        yield* say({ event: "final", text: "." });
        yield* TestClock.adjust(10);

        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);
            })
          )
        )
      );

      const recognitions = events.filter((e) => e.kind === "recognition");
      expect(recognitions).toEqual([
        {
          kind: "recognition",
          speechStartMs: 20,
          firstTextMs: 35,
          finalMs: 35,
          eager: false,
        },
        { kind: "recognition", speechStartMs: 85, finalMs: 115, eager: false },
        {
          kind: "recognition",
          speechStartMs: 175,
          firstTextMs: 200,
          finalMs: 220,
          eager: false,
        },
      ]);
      expect(events.filter((e) => e.kind === "model")).toEqual([]);
      expect(studio.synthesized).toEqual(["Ready."]);
    })
);

it.effect(
  "omits ttsFirstFrameMs for a discarded eager reply and records modelRequestMs on model failure",
  () =>
    Effect.gen(function* discardedAndFailed() {
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const { listen, say } = yield* spokenLines;
      const drafted = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, conversation).pipe(
          Effect.provideService(SttProvider, {
            listen,
          }),
          Effect.provideService(LlmProvider, {
            generate: (prompt) =>
              prompt.tail.turn === "Early"
                ? Stream.concat(
                    Stream.succeed("Draft."),
                    Stream.drain(
                      Stream.fromEffect(Deferred.succeed(drafted, true))
                    )
                  )
                : Stream.fail(
                    new CallRefused({ reason: "model", errorType: "HttpError" })
                  ),
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);
        yield* TestClock.adjust(50);
        yield* say({ event: "eager", text: "Early" });
        yield* Deferred.await(drafted);
        yield* TestClock.adjust(40);
        yield* say({ event: "final", text: "Different" });
        expect(yield* Queue.take(listening)).toBe(2);
        expect(yield* Queue.take(listening)).toBe(3);

        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);
            })
          )
        )
      );

      const discardedVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      expect(discardedVoice).toBeDefined();
      expect(discardedVoice?.kind === "voice" && discardedVoice.eager).toBe(
        true
      );
      expect(discardedVoice).not.toHaveProperty("ttsFirstFrameMs");

      const failedModel = events.find(
        (e) => e.kind === "model" && e.replyId === 3
      );

      expect(failedModel).toEqual({
        kind: "model",
        replyId: 3,
        eager: false,
        modelRequestMs: 90,
      });
      expect(failedModel).not.toHaveProperty("modelFirstWordMs");
    })
);

it.effect(
  "emits 1 Hz loudness peaks clamped to 0..32767 with lastLoudFrameMs and propagates lastLoudFrameMs to recognition",
  () =>
    Effect.gen(function* loudnessCadence() {
      const events: (typeof TimingEvent.Type)[] = [];

      yield* Effect.gen(function* pushAudio() {
        const timing = yield* VoiceTiming;
        const meter = timing.loudness();
        const recognition = timing.recognition();

        for (let i = 0; i < 10; i += 1) {
          const samples = new Int16Array(1600);

          if (i === 4) {
            samples[10] = -4200;
          }

          if (i === 7) {
            samples[10] = 299;
          }

          void meter.push(samples, 16_000, 1);
          yield* TestClock.adjust(100);
        }

        void recognition.observe({ event: "final", text: "First." });

        for (let i = 0; i < 10; i += 1) {
          const samples = new Int16Array(1600);

          if (i === 2) {
            samples[0] = -32_768;
          }

          void meter.push(samples, 16_000, 1);
          yield* TestClock.adjust(100);
        }

        for (let i = 0; i < 10; i += 1) {
          void meter.push(new Int16Array(1600), 16_000, 1);
          yield* TestClock.adjust(100);
        }

        void recognition.observe({ event: "final", text: "Second." });
        void recognition.observe({ event: "final", text: "Quiet." });
      }).pipe(
        Effect.provide(
          voiceTiming((e) => {
            events.push(e);
          })
        )
      );

      expect(events.every(isTimingEvent)).toBe(true);
      expect(events.filter((e) => e.kind === "loudness")).toEqual([
        { kind: "loudness", atMs: 900, peak: 4200, lastLoudFrameMs: 400 },
        { kind: "loudness", atMs: 1900, peak: 32_767, lastLoudFrameMs: 1200 },
        { kind: "loudness", atMs: 2900, peak: 0 },
      ]);
      expect(events.filter((e) => e.kind === "recognition")).toEqual([
        {
          kind: "recognition",
          speechStartMs: 1000,
          firstTextMs: 1000,
          lastLoudFrameMs: 400,
          finalMs: 1000,
          eager: false,
        },
        {
          kind: "recognition",
          speechStartMs: 3000,
          firstTextMs: 3000,
          lastLoudFrameMs: 1200,
          finalMs: 3000,
          eager: false,
        },
        {
          kind: "recognition",
          speechStartMs: 3000,
          firstTextMs: 3000,
          finalMs: 3000,
          eager: false,
        },
      ]);
    })
);

it.live(
  "records ttsConnectedMs, all voice milestones and 1 Hz track loudness through Flux and ElevenLabs wire adapters",
  () =>
    Effect.gen(function* wireTiming() {
      const wire = yield* speechWire;
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const loudnessSeen = yield* Deferred.make<boolean>();

      const source = yield* Effect.acquireRelease(
        Effect.sync(() => new AudioSource(16_000, 1)),
        (audio) => Effect.promise(() => audio.close())
      );

      const track = yield* Effect.acquireRelease(
        Effect.sync(() => LocalAudioTrack.createAudioTrack("audio", source)),
        (audio) => Effect.promise(() => audio.close(false))
      );

      const studio = recordingStudio({
        admitted: call,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* runWire() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, conversation).pipe(
          Effect.provideService(SttProvider, flux(track, wire.options)),
          Effect.provideService(TtsProvider, elevenLabs(wire.options)),
          Effect.provideService(LlmProvider, {
            generate: () => Stream.succeed("OK."),
          }),
          Effect.forkScoped
        );

        const audioPump = yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(1600, 440), 16_000, 1, 1600))
        ).pipe(Effect.delay(100), Effect.forever, Effect.forkScoped);

        expect(yield* Queue.take(listening)).toBe(1);
        yield* wire.spoken;
        yield* Deferred.await(loudnessSeen);

        yield* Fiber.interrupt(audioPump);
        yield* wire.send("StartOfTurn", "");
        yield* wire.send("Update", "Hello");
        yield* wire.send("EndOfTurn", "Hello.");
        expect(yield* Queue.take(listening)).toBe(2);

        yield* session.close();
        const draining = yield* wire.closeRequested;
        draining.close(1000);
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);

              if (e.kind === "loudness") {
                Deferred.doneUnsafe(loudnessSeen, Effect.succeed(true));
              }
            })
          )
        )
      );

      expect(events.every(isTimingEvent)).toBe(true);
      expect(events.some((e) => e.kind === "greeting")).toBe(true);
      expect(events.some((e) => e.kind === "recognition")).toBe(true);
      expect(events.some((e) => e.kind === "model")).toBe(true);

      const loudness = events.find((e) => e.kind === "loudness");
      expect(loudness).toBeDefined();
      expect(loudness?.kind === "loudness" && loudness.peak).toBeGreaterThan(
        1000
      );
      expect(
        loudness?.kind === "loudness" && loudness.peak
      ).toBeLessThanOrEqual(32_767);
      expect(
        loudness?.kind === "loudness" &&
          isNonNegativeInt(loudness.lastLoudFrameMs)
      ).toBe(true);

      const recognition = events.find((e) => e.kind === "recognition");
      expect(recognition).toBeDefined();

      if (recognition?.kind === "recognition") {
        expect(recognition.eager).toBe(false);
        expect(isNonNegativeInt(recognition.lastLoudFrameMs)).toBe(true);
      }

      const replyVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      expect(replyVoice).toBeDefined();

      if (replyVoice?.kind === "voice") {
        expect(replyVoice.eager).toBe(false);
        expect(isNonNegativeInt(replyVoice.ttsConnectedMs)).toBe(true);
        expect(isNonNegativeInt(replyVoice.ttsFirstTextMs)).toBe(true);
        expect(isNonNegativeInt(replyVoice.ttsFirstAudioMs)).toBe(true);
        expect(isNonNegativeInt(replyVoice.ttsFirstFrameMs)).toBe(true);
        expect(replyVoice.ttsFirstAudioMs).toBeGreaterThanOrEqual(
          replyVoice.ttsFirstTextMs ?? 0
        );
        expect(replyVoice.ttsFirstFrameMs).toBeGreaterThanOrEqual(
          replyVoice.ttsFirstAudioMs ?? 0
        );
      }
    })
);

it.effect(
  "never leaks caller words, assistant text or raw provider errors into any timing event, and isolates callback throws",
  () =>
    Effect.gen(function* privacyAndIsolation() {
      const callerSecret = "CALLER_SECRET_PHRASE_8391";
      const assistantSecret = "ASSISTANT_SECRET_REPLY_4429";
      const providerErrorSecret = "PROVIDER_RAW_ERROR_7712";
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, {
          ...conversation,
          greeting: "GREETING_SECRET_TEXT_1111",
        }).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(LlmProvider, {
            generate: (prompt) =>
              prompt.tail.turn.includes("FAIL")
                ? Stream.die(new Error(providerErrorSecret))
                : Stream.succeed(assistantSecret),
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);
        yield* Queue.offer(input, { event: "resumed", text: "" });
        yield* Queue.offer(input, { event: "interim", text: callerSecret });
        yield* Queue.offer(input, { event: "final", text: callerSecret });
        expect(yield* Queue.take(listening)).toBe(2);

        yield* Queue.offer(input, {
          event: "final",
          text: `FAIL ${callerSecret}`,
        });
        expect(yield* Queue.take(listening)).toBe(3);

        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);

              if (events.length === 1) {
                throw new Error(providerErrorSecret);
              }
            })
          )
        )
      );

      expect(events.length).toBeGreaterThanOrEqual(5);

      for (const event of events) {
        expect(isTimingEvent(event)).toBe(true);

        for (const [key, value] of Object.entries(event)) {
          if (key === "kind") {
            expect([
              "recognition",
              "model",
              "voice",
              "loudness",
              "greeting",
            ]).toContain(value);
          } else if (key === "eager") {
            expect(isBoolean(value)).toBe(true);
          } else {
            expect(isNonNegativeInt(value)).toBe(true);
          }
        }
      }

      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain(callerSecret);
      expect(serialized).not.toContain(assistantSecret);
      expect(serialized).not.toContain(providerErrorSecret);
      expect(serialized).not.toContain("GREETING_SECRET_TEXT_1111");
    })
);

it.effect(
  "clears eager and eagerMs when resumed follows an early eager boundary",
  () =>
    Effect.gen(function* clearEagerOnResumed() {
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, conversation).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(LlmProvider, {
            generate: () => Stream.succeed("OK."),
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);

        yield* TestClock.adjust(100);
        yield* Queue.offer(input, { event: "resumed", text: "" });
        yield* TestClock.adjust(40);
        yield* Queue.offer(input, { event: "eager", text: "Wait" });
        yield* TestClock.adjust(50);
        yield* Queue.offer(input, { event: "resumed", text: "Wait a second" });
        yield* TestClock.adjust(60);
        yield* Queue.offer(input, { event: "final", text: "Wait a second." });
        expect(yield* Queue.take(listening)).toBe(2);
        expect(yield* Queue.take(listening)).toBe(3);

        yield* TestClock.adjust(100);
        yield* Queue.offer(input, { event: "resumed", text: "" });
        yield* TestClock.adjust(30);
        yield* Queue.offer(input, { event: "eager", text: "First" });
        yield* TestClock.adjust(40);
        yield* Queue.offer(input, { event: "resumed", text: "First and" });
        yield* TestClock.adjust(50);
        yield* Queue.offer(input, { event: "eager", text: "First and second" });
        yield* TestClock.adjust(60);
        yield* Queue.offer(input, { event: "final", text: "First and second" });
        expect(yield* Queue.take(listening)).toBe(4);
        expect(yield* Queue.take(listening)).toBe(5);

        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(
        Effect.provide(
          Layer.merge(
            studio.layer,
            voiceTiming((e) => {
              events.push(e);
            })
          )
        )
      );

      const recognitions = events.filter((e) => e.kind === "recognition");
      expect(recognitions).toEqual([
        {
          kind: "recognition",
          speechStartMs: 100,
          firstTextMs: 140,
          finalMs: 250,
          eager: false,
        },
        {
          kind: "recognition",
          speechStartMs: 350,
          firstTextMs: 380,
          eagerMs: 470,
          finalMs: 530,
          eager: true,
        },
      ]);
    })
);

const rejected = (label: string) => () => Promise.reject(new Error(label));

it.live(
  "isolates async onEvent rejections and throwing custom VoiceTimingRecorder implementations",
  () =>
    Effect.gen(function* isolatedRecorders() {
      let unhandled = 0;

      const onUnhandled = () => {
        unhandled += 1;
      };

      process.on("unhandledRejection", onUnhandled);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.off("unhandledRejection", onUnhandled);
        })
      );

      const runWith = Effect.fnUntraced(function* runWith(
        timingLayer: Layer.Layer<VoiceTiming>
      ) {
        const listening = yield* Queue.unbounded<number>();
        const input = yield* Queue.unbounded<typeof Transcript.Type>();

        const studio = recordingStudio({
          admitted: call,
          output: [{ ...batch(1), words: [] }],
          onOutput: (event, id) => {
            if (event === "listening") {
              Queue.offerUnsafe(listening, id);
            }
          },
        });

        const wire = yield* speechWire;

        yield* Effect.gen(function* callBody() {
          const session = yield* openCall(call, config);

          const worker = yield* converse(session, conversation).pipe(
            Effect.provideService(SttProvider, {
              listen: () => Stream.fromQueue(input),
            }),
            Effect.provideService(LlmProvider, {
              generate: () => Stream.succeed("Still works."),
            }),
            Effect.provideService(TtsProvider, elevenLabs(wire.options)),
            Effect.forkScoped
          );

          expect(yield* Queue.take(listening)).toBe(1);
          yield* Queue.offer(input, { event: "resumed", text: "" });
          yield* Queue.offer(input, { event: "final", text: "Hello?" });
          expect(yield* Queue.take(listening)).toBe(2);
          expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(true);

          yield* session.close();
          yield* Fiber.join(worker);
        }).pipe(Effect.provide(Layer.merge(studio.layer, timingLayer)));
      });

      const rejectingLayer = voiceTiming(rejected("async boom"));

      const throwingRecorder: VoiceTimingRecorder = {
        now: () => {
          throw new Error("now boom");
        },
        recognition: () => {
          throw new Error("recognition boom");
        },
        model: () => {
          throw new Error("model boom");
        },
        ttsEager: () => {
          throw new Error("ttsEager boom");
        },
        ttsFirstText: () => {
          throw new Error("ttsFirstText boom");
        },
        ttsConnected: () => {
          throw new Error("ttsConnected boom");
        },
        ttsFirstAudio: () => {
          throw new Error("ttsFirstAudio boom");
        },
        ttsFirstFrame: () => {
          throw new Error("ttsFirstFrame boom");
        },
        flushVoice: () => {
          throw new Error("flushVoice boom");
        },
        loudness: () => {
          throw new Error("loudness boom");
        },
        greetingOpen: () => {
          throw new Error("greetingOpen boom");
        },
        greetingStart: () => {
          throw new Error("greetingStart boom");
        },
        greetingEnd: () => {
          throw new Error("greetingEnd boom");
        },
      };

      const rejectingMethodRecorder: VoiceTimingRecorder = {
        now: () => 0,
        recognition: () => ({
          observe: rejected("observe reject"),
        }),
        model: () => ({
          request: rejected("request reject"),
          firstWord: rejected("firstWord reject"),
          finish: rejected("finish reject"),
        }),
        ttsEager: rejected("ttsEager reject"),
        ttsFirstText: rejected("ttsFirstText reject"),
        ttsConnected: rejected("ttsConnected reject"),
        ttsFirstAudio: rejected("ttsFirstAudio reject"),
        ttsFirstFrame: rejected("ttsFirstFrame reject"),
        flushVoice: rejected("flushVoice reject"),
        loudness: () => ({
          push: rejected("push reject"),
        }),
        greetingOpen: rejected("greetingOpen reject"),
        greetingStart: rejected("greetingStart reject"),
        greetingEnd: rejected("greetingEnd reject"),
      };

      yield* runWith(rejectingLayer);
      yield* runWith(Layer.succeed(VoiceTiming, throwingRecorder));
      yield* runWith(Layer.succeed(VoiceTiming, rejectingMethodRecorder));
      yield* Effect.callback<boolean>((resume) => {
        setImmediate(() => {
          resume(Effect.succeed(true));
        });
      });

      expect(unhandled).toBe(0);
    })
);
