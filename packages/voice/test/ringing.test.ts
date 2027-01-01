import { expect, it } from "@effect/vitest";
import { AudioFrame, AudioSource, LocalAudioTrack } from "@livekit/rtc-node";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import type {
  AudioFrame as VoiceAudioFrame,
  TimingEvent,
  Transcript,
} from "../src/contracts.js";
import { converse } from "../src/conversation.js";
import {
  CallRefused,
  LlmProvider,
  SttProvider,
  TtsProvider,
  makePrompt,
  openCall,
  voiceTiming,
} from "../src/index.js";
import { flux } from "../src/livekit.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config } from "./fixture.js";
import { readPacket } from "./lip-packet.js";
import { speechWire, tone } from "./wire.js";

const baseConversation = {
  greeting: "Hey, it's ShitRat. What's up?",
  revision: () => "1",
  clock: () => "now",
  prompt: makePrompt("Example", []),
};

const wordsByFrame = new Map<
  number,
  readonly {
    readonly text: string;
    readonly startTime: number;
    readonly endTime: number;
  }[]
>([
  [0, [{ text: "Hey,", startTime: 0, endTime: 0.3 }]],
  [3, [{ text: "it's", startTime: 0.3, endTime: 0.6 }]],
  [6, [{ text: "ShitRat.", startTime: 0.6, endTime: 1.1 }]],
]);

const makeTimedFrames = (): readonly (typeof VoiceAudioFrame.Type)[] =>
  Array.from({ length: 12 }, (_, index) => ({
    audio: new Uint8Array(1600 * 2).fill(index + 1),
    sampleRate: 16_000,
    channels: 1,
    words: wordsByFrame.get(index) ?? [],
  }));

it.effect(
  "plays the greeting once as soon as synthesis is ready when picked up early",
  () =>
    Effect.gen(function* earlyPickup() {
      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      const releaseTts = yield* Deferred.make<boolean>();
      const ttsStarted = yield* Deferred.make<boolean>();
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      let synthCalls = 0;

      const studio = recordingStudio({
        admitted: call,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(SttProvider, {
          listen: () => Stream.fromQueue(input),
        }),
        Effect.provideService(TtsProvider, {
          synthesize: (_, text) =>
            Stream.unwrap(
              Effect.gen(function* synth() {
                synthCalls += 1;
                const callNum = synthCalls;
                yield* Stream.runDrain(text);

                if (callNum === 1) {
                  yield* Deferred.succeed(ttsStarted, true);
                  yield* Deferred.await(releaseTts);
                }

                return Stream.succeed({ ...batch(callNum), words: [] });
              })
            ),
        }),
        Effect.provideService(LlmProvider, {
          generate: () => Stream.succeed("All good."),
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* Deferred.await(ttsStarted);
      yield* Deferred.succeed(pickedUp, true);
      yield* TestClock.adjust(50);

      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);

      yield* Deferred.succeed(releaseTts, true);
      expect(yield* Queue.take(listening)).toBe(1);
      yield* TestClock.adjust(10);

      expect(studio.frames.map(({ replyId }) => replyId)).toEqual([1]);
      expect(
        studio.affects
          .filter(({ replyId }) => replyId === 1)
          .map(({ packet }) => packet.kind)
      ).toEqual(["speaking", "listening"]);

      yield* Queue.offer(input, { event: "final", text: "Hello?" });
      expect(yield* Queue.take(listening)).toBe(2);
      expect(synthCalls).toBe(2);

      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "answers speech spoken immediately at pick-up over the greeting once the greeting ends",
  () =>
    Effect.gen(function* speakAtPickup() {
      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      const drainGreeting = yield* Deferred.make<boolean>();
      const greetingPlaying = yield* Deferred.make<boolean>();
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      const prompts: unknown[] = [];

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        beforeDrained: (id) =>
          id === 1
            ? Deferred.succeed(greetingPlaying, true).pipe(
                Effect.andThen(Deferred.await(drainGreeting))
              )
            : Effect.void,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(SttProvider, {
          listen: () => Stream.fromQueue(input),
        }),
        Effect.provideService(LlmProvider, {
          generate: (prompt) => {
            prompts.push(Redacted.value(prompt.messages));

            return Stream.succeed("Got it.");
          },
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* TestClock.adjust(1000);
      expect(studio.frames).toEqual([]);

      yield* Deferred.succeed(pickedUp, true);
      yield* Deferred.await(greetingPlaying);

      yield* Queue.offer(input, { event: "resumed", text: "" });
      yield* Queue.offer(input, { event: "final", text: "What is my status?" });
      yield* TestClock.adjust(1);

      expect(prompts).toEqual([]);
      expect(session.status().phase).toBe("greeting");

      yield* Deferred.succeed(drainGreeting, true);
      expect(yield* Queue.take(listening)).toBe(1);
      expect(yield* Queue.take(listening)).toBe(2);

      expect(prompts).toEqual([
        [
          { role: "system", content: "Example" },
          { role: "assistant", content: baseConversation.greeting },
          { role: "user", content: "What is my status?" },
        ],
      ]);

      yield* session.close();
      yield* Fiber.join(worker);
    })
);

for (const greetingFailed of [false, true]) {
  it.effect(
    `ends the call when a pickedUp effect fails directly (greetingFailed=${String(greetingFailed)})`,
    () =>
      Effect.gen(function* failingPickupEndsCall() {
        const pickedUp = yield* Deferred.make<boolean, CallRefused>();
        const studio = recordingStudio({ admitted: call });

        const session = yield* openCall(call, config).pipe(
          Effect.provide(studio.layer)
        );

        const id = yield* session.startGreeting(Deferred.await(pickedUp));

        if (greetingFailed) {
          expect(yield* session.fail(id, "synthesis", "HttpError")).toBe(true);
          expect(session.status().phase).toBe("listening");
        } else {
          yield* session.push(id, batch(1));
          yield* session.finish(id);
          expect(session.status().phase).toBe("greeting");
        }

        yield* Deferred.fail(
          pickedUp,
          new CallRefused({ reason: "disconnected" })
        );
        yield* session.stopped;

        expect(session.status().phase).toBe("closed");
        expect(studio.frames).toEqual([]);
        expect(studio.lips).toEqual([]);
        expect(studio.affects).toEqual([]);
      })
  );
}

it.live(
  "discards loud pre-pickup audio and buffers post-pickup audio spoken while Flux is still connecting",
  () =>
    Effect.gen(function* fluxConnectBuffering() {
      const wire = yield* speechWire;
      wire.holdUpgrade(true);

      const source = yield* Effect.acquireRelease(
        Effect.sync(() => new AudioSource(16_000, 1)),
        (audio) => Effect.promise(() => audio.close())
      );

      const track = yield* Effect.acquireRelease(
        Effect.sync(() => LocalAudioTrack.createAudioTrack("input", source)),
        (audio) => Effect.promise(() => audio.close(false))
      );

      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      const listening = yield* Queue.unbounded<number>();
      const prompts: unknown[] = [];

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        notes: ["secret note"],
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(SttProvider, flux(track, wire.options)),
        Effect.provideService(LlmProvider, {
          generate: (prompt) => {
            prompts.push(Redacted.value(prompt.messages));

            return Stream.succeed("Heard you.");
          },
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      for (let i = 0; i < 6; i += 1) {
        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(1600, 440), 16_000, 1, 1600))
        );
      }

      yield* Effect.promise(() => source.waitForPlayout());
      expect(wire.state().audioBytes).toBe(0);
      expect(wire.requests).toEqual([]);
      expect(studio.queries).toEqual([]);
      expect(prompts).toEqual([]);
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);

      yield* Deferred.succeed(pickedUp, true);
      yield* wire.opening;

      for (let i = 0; i < 6; i += 1) {
        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(1600, 880), 16_000, 1, 1600))
        );
      }

      yield* Effect.promise(() => source.waitForPlayout());
      expect(wire.state().audioBytes).toBe(0);

      wire.acceptUpgrade();
      expect(yield* wire.spoken.pipe(Effect.timeout(2000))).toBe(true);
      expect(wire.state().audioBytes).toBeGreaterThan(0);

      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EndOfTurn", "Spoke during connect.");
      expect(yield* Queue.take(listening)).toBe(1);
      expect(yield* Queue.take(listening)).toBe(2);

      expect(prompts).toEqual([
        [
          { role: "system", content: "Example" },
          { role: "assistant", content: baseConversation.greeting },
          { role: "user", content: "Spoke during connect." },
        ],
      ]);

      yield* session.close();
      const closing = yield* wire.closeRequested;
      closing.close(1000);
      yield* Fiber.join(worker);
    })
);

it.effect(
  "emits zero audio, zero lips and zero leaks when hung up while ringing",
  () =>
    Effect.gen(function* hangupWhileRinging() {
      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      let sttStarted = 0;
      let llmCalls = 0;

      const studio = recordingStudio({
        admitted: call,
        output: makeTimedFrames(),
        notes: ["should never read"],
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(SttProvider, {
          listen: () => {
            sttStarted += 1;

            return Stream.never;
          },
        }),
        Effect.provideService(LlmProvider, {
          generate: () => {
            llmCalls += 1;

            return Stream.succeed("Never.");
          },
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* TestClock.adjust(30_000);
      expect(studio.synthesized).toEqual([baseConversation.greeting]);
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);
      expect(sttStarted).toBe(0);

      yield* session.close();
      yield* Fiber.join(worker);

      expect(session.status().phase).toBe("closed");
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 1,
        outcome: "cut",
        playedMs: 0,
      });
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);
      expect(studio.queries).toEqual([]);
      expect(sttStarted).toBe(0);
      expect(llmCalls).toBe(0);
    })
);

it.effect(
  "leaves quietly with zero audio and zero lips when pickedUp fails after 90 s",
  () =>
    Effect.gen(function* ringingTimeout90s() {
      const neverPickedUp = Deferred.makeUnsafe<boolean, CallRefused>();
      let sttStarted = 0;

      const studio = recordingStudio({
        admitted: call,
        output: makeTimedFrames(),
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const pickedUp = Deferred.await(neverPickedUp).pipe(
        Effect.timeoutOrElse({
          duration: 90_000,
          orElse: () =>
            Effect.fail(new CallRefused({ reason: "disconnected" })),
        })
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp,
      }).pipe(
        Effect.provideService(SttProvider, {
          listen: () => {
            sttStarted += 1;

            return Stream.never;
          },
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* TestClock.adjust(89_999);
      expect(session.status().phase).toBe("greeting");
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);
      expect(sttStarted).toBe(0);

      yield* TestClock.adjust(1);
      yield* Effect.exit(Fiber.join(worker));

      expect(session.status().phase).toBe("closed");
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);
      expect(sttStarted).toBe(0);
    })
);

for (const mode of ["immediate", "after-partial-chunk"] as const) {
  it.effect(
    `keeps the call alive and listens after pick-up when ElevenLabs fails (${mode}) while ringing`,
    () =>
      Effect.gen(function* ttsFailsWhileRinging() {
        const pickedUp = yield* Deferred.make<boolean, CallRefused>();
        const listening = yield* Queue.unbounded<number>();
        const input = yield* Queue.unbounded<typeof Transcript.Type>();
        let sttStarted = 0;
        let synthCalls = 0;

        const studio = recordingStudio({
          admitted: call,
          onOutput: (event, id) => {
            if (event === "listening") {
              Queue.offerUnsafe(listening, id);
            }
          },
        });

        const session = yield* openCall(call, config).pipe(
          Effect.provide(studio.layer)
        );

        const worker = yield* converse(session, {
          ...baseConversation,
          pickedUp: Deferred.await(pickedUp),
        }).pipe(
          Effect.provideService(SttProvider, {
            listen: () => {
              sttStarted += 1;

              return Stream.fromQueue(input);
            },
          }),
          Effect.provideService(TtsProvider, {
            synthesize: (_, text) =>
              Stream.unwrap(
                Effect.gen(function* synth() {
                  synthCalls += 1;
                  yield* Stream.runDrain(text);

                  if (synthCalls === 1) {
                    const fail = Stream.fail(
                      new CallRefused({ reason: "synthesis" })
                    );

                    return mode === "immediate"
                      ? fail
                      : Stream.concat(
                          Stream.succeed({ ...batch(1), words: [] }),
                          fail
                        );
                  }

                  return Stream.succeed({ ...batch(2), words: [] });
                })
              ),
          }),
          Effect.provideService(LlmProvider, {
            generate: () => Stream.succeed("I am here."),
          }),
          Effect.provide(studio.layer),
          Effect.forkScoped
        );

        yield* TestClock.adjust(20_000);
        expect(synthCalls).toBe(1);
        expect(sttStarted).toBe(0);
        expect(studio.frames).toEqual([]);
        expect(studio.lips).toEqual([]);
        expect(studio.affects).toEqual([]);
        expect(session.status().phase).not.toBe("closed");

        yield* Deferred.succeed(pickedUp, true);
        expect(yield* Queue.take(listening)).toBe(1);
        expect(sttStarted).toBe(1);
        expect(synthCalls).toBe(1);
        expect(studio.frames).toEqual([]);

        yield* Queue.offer(input, { event: "final", text: "Are you there?" });
        expect(yield* Queue.take(listening)).toBe(2);
        expect(synthCalls).toBe(2);
        expect(studio.frames.map(({ replyId }) => replyId)).toEqual([2]);

        yield* session.close();
        yield* Fiber.join(worker);
      })
  );
}

it.effect(
  "ignores STT, recall and LLM completely before pick-up even if STT already has transcripts",
  () =>
    Effect.gen(function* noRecognitionBeforePickup() {
      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      let sttStarted = 0;
      const prompts: unknown[] = [];

      const studio = recordingStudio({
        admitted: call,
        output: [{ ...batch(1), words: [] }],
        notes: ["private note"],
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const worker = yield* converse(session, {
        ...baseConversation,
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(SttProvider, {
          listen: () => {
            sttStarted += 1;

            return Stream.fromIterable([
              { event: "interim" as const, text: "Before pickup" },
              { event: "final" as const, text: "Before pickup" },
            ]);
          },
        }),
        Effect.provideService(LlmProvider, {
          generate: (prompt) => {
            prompts.push(Redacted.value(prompt.messages));

            return Stream.succeed("Should not run.");
          },
        }),
        Effect.provide(studio.layer),
        Effect.forkScoped
      );

      yield* TestClock.adjust(15_000);
      expect(sttStarted).toBe(0);
      expect(studio.queries).toEqual([]);
      expect(prompts).toEqual([]);
      expect(studio.frames).toEqual([]);
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);

      yield* session.close();
      yield* Fiber.join(worker);
      expect(sttStarted).toBe(0);
      expect(studio.queries).toEqual([]);
      expect(prompts).toEqual([]);
    })
);

it.effect(
  "keeps sound, lips-first ordering and word timestamps accurate after 60 s of ringing",
  () =>
    Effect.gen(function* ringing60sLipsAndSound() {
      const pickedUp = yield* Deferred.make<boolean, CallRefused>();
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      const order: string[] = [];
      const timings: (typeof TimingEvent.Type)[] = [];

      const studio = recordingStudio({
        admitted: call,
        output: makeTimedFrames(),
        onOutput: (event, id) => {
          if (
            id === 1 &&
            (event === "lips" || event === "play" || event === "speaking")
          ) {
            order.push(event);
          }

          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      const timingLayer = voiceTiming((event) => {
        timings.push(event);
      });

      const callLayer = Layer.merge(studio.layer, timingLayer);

      return yield* Effect.gen(function* runCall() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, {
          ...baseConversation,
          pickedUp: Deferred.await(pickedUp),
        }).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.forkScoped
        );

        yield* TestClock.adjust(60_000);
        expect(studio.synthesized).toEqual([baseConversation.greeting]);
        expect(session.status().phase).toBe("greeting");
        expect(studio.frames).toEqual([]);
        expect(studio.lips).toEqual([]);
        expect(studio.affects).toEqual([]);

        yield* Deferred.succeed(pickedUp, true);
        expect(yield* Queue.take(listening)).toBe(1);
        yield* TestClock.adjust(50);

        expect(studio.frames).toHaveLength(12);
        expect(studio.frames.map(({ audio }) => audio[0])).toEqual(
          Array.from({ length: 12 }, (_, i) => i + 1)
        );

        const firstLip = order.indexOf("lips");
        const firstPlay = order.indexOf("play");
        expect(firstLip).toBeGreaterThanOrEqual(0);
        expect(firstPlay).toBeGreaterThan(firstLip);

        const packets = studio.lips.map(({ packet }) => readPacket(packet));
        expect(packets.length).toBeGreaterThan(0);
        expect(packets[0]).toMatchObject({ line: "1", n: 1, hop: 0 });
        expect(packets.at(-1)?.end).toBe(1);

        let expectedHop = 0;

        for (const [index, packet] of packets.entries()) {
          expect(packet.n).toBe(index + 1);
          expect(packet.hop).toBe(expectedHop);
          expectedHop += Buffer.from(packet.loud, "base64").length / 5;
        }

        expect(expectedHop).toBe(12 * 10 - 1);

        const cues = packets.flatMap((packet) => packet.words ?? []);
        expect(cues.map(([start, end]) => [start, end])).toEqual([
          [0, 300],
          [300, 600],
          [600, 1100],
        ]);

        const voiceEvent = timings.find(
          (e) => e.kind === "voice" && e.replyId === 1
        );

        expect(voiceEvent).toMatchObject({
          kind: "voice",
          replyId: 1,
          eager: false,
          ttsFirstAudioMs: 0,
          ttsFirstFrameMs: 60_000,
        });

        const greetingEvent = timings.find((e) => e.kind === "greeting");

        expect(greetingEvent).toMatchObject({
          kind: "greeting",
          greetingStartMs: 60_000,
        });

        yield* session.close();
        yield* Fiber.join(worker);
      }).pipe(Effect.provide(callLayer));
    })
);
