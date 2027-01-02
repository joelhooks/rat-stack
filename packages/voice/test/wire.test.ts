import { expect, it } from "@effect/vitest";
import {
  createTimedString,
  DEFAULT_API_CONNECT_OPTIONS,
} from "@livekit/agents";
import { AudioFrame, AudioSource, LocalAudioTrack } from "@livekit/rtc-node";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Schedule,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import type { TimingEvent, Transcript } from "../src/contracts.js";
import { converse } from "../src/conversation.js";
import { heardText } from "../src/history.js";
import {
  CallRefused,
  LlmProvider,
  makePrompt,
  openCall,
  SttProvider,
  TtsProvider,
  voiceTiming,
} from "../src/index.js";
import { lipLine } from "../src/lip-line.js";
import { elevenLabs, flux } from "../src/livekit.js";
import { PCM_CEILING } from "../src/pcm-gain.js";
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
      yield* wire.synthesisConnected;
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
        Stream.fromEffect(
          wire.synthesisConnected.pipe(
            Effect.andThen(Effect.fail(new CallRefused({ reason: "model" })))
          )
        )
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

const parallelConversation = {
  greeting: "Ready.",
  revision: () => "1",
  clock: () => "now",
  prompt: makePrompt("Example", []),
};

it.live(
  "buffers chunks emitted before ElevenLabs connects and drains them in exact order with zero words dropped",
  () =>
    Effect.gen(function* modelFasterThanConnect() {
      const wire = yield* speechWire;
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      const preConnectBuffered = yield* Deferred.make<boolean>();
      const allowTail = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        admitted: call,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* run() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, parallelConversation).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(TtsProvider, elevenLabs(wire.options)),
          Effect.provideService(LlmProvider, {
            generate: () =>
              Stream.concat(
                Stream.fromIterable([
                  "First chunk one, ",
                  "second chunk two, ",
                  "third chunk three. ",
                ]).pipe(
                  Stream.onEnd(Deferred.succeed(preConnectBuffered, true))
                ),
                Stream.fromEffect(
                  Deferred.await(allowTail).pipe(
                    Effect.as("Fourth chunk after connect.")
                  )
                )
              ),
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);
        wire.holdUpgrade(true);

        yield* Queue.offer(input, { event: "final", text: "Count to four." });
        yield* wire.opening;
        yield* Deferred.await(preConnectBuffered);

        expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(false);
        wire.acceptUpgrade();
        yield* Deferred.succeed(allowTail, true);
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

      expect(wire.inputs.slice(1).join(" ")).toBe(
        "First chunk one, second chunk two, third chunk three. Fourth chunk after connect."
      );
      expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(true);
      expect(wire.state().activeSynthesis).toBe(0);

      const modelEvent = events.find(
        (e) => e.kind === "model" && e.replyId === 2
      );

      const voiceEvent = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      expect(modelEvent).toBeDefined();
      expect(voiceEvent).toBeDefined();

      if (modelEvent?.kind === "model" && voiceEvent?.kind === "voice") {
        expect(modelEvent.eager).toBe(false);
        expect(voiceEvent.eager).toBe(false);
        expect(modelEvent.modelRequestMs).toBeLessThanOrEqual(
          voiceEvent.ttsConnectedMs ?? -1
        );
      }
    })
);

for (const mode of ["error", "timeout"] as const) {
  it.effect(
    `model ${mode} while ElevenLabs is connecting reports model reason, aborts TTS and keeps the call alive`,
    () =>
      Effect.gen(function* modelFaultWhileConnecting() {
        const wire = yield* speechWire;
        const listening = yield* Queue.unbounded<number>();
        const input = yield* Queue.unbounded<typeof Transcript.Type>();
        const started = yield* Deferred.make<boolean>();
        const stopped = yield* Deferred.make<boolean>();
        const failNow = yield* Deferred.make<boolean>();

        const studio = recordingStudio({
          admitted: call,
          onOutput: (event, id) => {
            if (event === "listening") {
              Queue.offerUnsafe(listening, id);
            }
          },
        });

        yield* Effect.gen(function* run() {
          const session = yield* openCall(call, config);

          const worker = yield* converse(session, {
            ...parallelConversation,
            modelIdleTimeoutMs: 120,
          }).pipe(
            Effect.provideService(SttProvider, {
              listen: () => Stream.fromQueue(input),
            }),
            Effect.provideService(TtsProvider, elevenLabs(wire.options)),
            Effect.provideService(LlmProvider, {
              generate: (prompt) => {
                if (prompt.tail.turn === "First") {
                  return mode === "error"
                    ? Stream.fromEffect(
                        Deferred.await(failNow).pipe(
                          Effect.andThen(
                            Effect.fail(
                              new CallRefused({
                                reason: "model",
                                errorType: "HttpError",
                              })
                            )
                          )
                        )
                      ).pipe(
                        Stream.onStart(Deferred.succeed(started, true)),
                        Stream.ensuring(Deferred.succeed(stopped, true))
                      )
                    : Stream.never.pipe(
                        Stream.onStart(Deferred.succeed(started, true)),
                        Stream.ensuring(Deferred.succeed(stopped, true))
                      );
                }

                return Stream.succeed("Recovered.");
              },
            }),
            Effect.forkScoped
          );

          expect(yield* Queue.take(listening)).toBe(1);
          wire.holdUpgrade(true);

          yield* Queue.offer(input, { event: "final", text: "First" });
          yield* wire.opening;
          yield* Deferred.await(started);

          yield* mode === "error"
            ? Deferred.succeed(failNow, true)
            : TestClock.adjust(120);

          expect(yield* Queue.take(listening)).toBe(2);
          expect(yield* wire.abandoned).toBe(true);
          expect(yield* Deferred.await(stopped)).toBe(true);
          expect(Option.getOrThrow(session.lastOutcome())).toEqual({
            replyId: 2,
            outcome: "failed",
            reason: "model",
            errorType: mode === "error" ? "HttpError" : "TimeoutException",
            playedMs: 0,
          });
          expect(wire.state().activeSynthesis).toBe(0);

          wire.holdUpgrade(false);
          yield* Queue.offer(input, { event: "final", text: "Second" });
          expect(yield* Queue.take(listening)).toBe(3);
          expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
            replyId: 3,
            outcome: "finished",
          });
          expect(wire.inputs.at(-1)).toBe("Recovered.");
          expect(wire.state().activeSynthesis).toBe(0);

          yield* session.close();
          yield* Fiber.join(worker);
        }).pipe(Effect.provide(studio.layer));
      })
  );
}

for (const mode of ["refused", "timeout"] as const) {
  it.effect(
    `TTS connect ${mode} while model is starting reports synthesis reason, interrupts model and keeps the call alive`,
    () =>
      Effect.gen(function* ttsFaultWhileModelStarting() {
        const wire = yield* speechWire;
        const listening = yield* Queue.unbounded<number>();
        const input = yield* Queue.unbounded<typeof Transcript.Type>();
        const started = yield* Deferred.make<boolean>();
        const stopped = yield* Deferred.make<boolean>();

        const studio = recordingStudio({
          admitted: call,
          onOutput: (event, id) => {
            if (event === "listening") {
              Queue.offerUnsafe(listening, id);
            }
          },
        });

        yield* Effect.gen(function* run() {
          const session = yield* openCall(call, config);

          const worker = yield* converse(session, {
            ...parallelConversation,
            modelIdleTimeoutMs: DEFAULT_API_CONNECT_OPTIONS.timeoutMs + 5000,
          }).pipe(
            Effect.provideService(SttProvider, {
              listen: () => Stream.fromQueue(input),
            }),
            Effect.provideService(TtsProvider, elevenLabs(wire.options)),
            Effect.provideService(LlmProvider, {
              generate: (prompt) =>
                prompt.tail.turn === "First"
                  ? Stream.concat(
                      Stream.succeed("Partial chunk."),
                      Stream.never
                    ).pipe(
                      Stream.onStart(Deferred.succeed(started, true)),
                      Stream.ensuring(Deferred.succeed(stopped, true))
                    )
                  : Stream.succeed("Recovered."),
            }),
            Effect.forkScoped
          );

          expect(yield* Queue.take(listening)).toBe(1);

          if (mode === "refused") {
            wire.refuseNextUpgrade();
          } else {
            wire.holdUpgrade(true);
          }

          yield* Queue.offer(input, { event: "final", text: "First" });
          yield* Deferred.await(started);

          if (mode === "timeout") {
            yield* wire.opening;
            yield* TestClock.adjust(DEFAULT_API_CONNECT_OPTIONS.timeoutMs);
          }

          expect(yield* Queue.take(listening)).toBe(2);

          if (mode === "timeout") {
            expect(yield* wire.abandoned).toBe(true);
          }

          expect(yield* Deferred.await(stopped)).toBe(true);
          expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
            replyId: 2,
            outcome: "failed",
            reason: "synthesis",
            playedMs: 0,
          });
          expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(
            false
          );
          expect(wire.state().activeSynthesis).toBe(0);

          wire.holdUpgrade(false);
          yield* Queue.offer(input, { event: "final", text: "Second" });
          expect(yield* Queue.take(listening)).toBe(3);
          expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
            replyId: 3,
            outcome: "finished",
          });
          expect(wire.inputs.at(-1)).toBe("Recovered.");
          expect(wire.state().activeSynthesis).toBe(0);

          yield* session.close();
          yield* Fiber.join(worker);
        }).pipe(Effect.provide(studio.layer));
      })
  );
}

it.live(
  "caller talking on (TurnResumed) while both model and TTS are starting cancels both with zero audio and zero draft history",
  () =>
    Effect.gen(function* bargeInWhileBothStarting() {
      const wire = yield* speechWire;
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      const draftEmitted = yield* Deferred.make<boolean>();
      const modelStopped = yield* Deferred.make<boolean>();
      const seenMessages: unknown[] = [];

      const studio = recordingStudio({
        admitted: call,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* run() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, parallelConversation).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(TtsProvider, elevenLabs(wire.options)),
          Effect.provideService(LlmProvider, {
            generate: (prompt) => {
              seenMessages.push(Redacted.value(prompt.messages));

              if (prompt.tail.turn === "Wait a second") {
                return Stream.concat(
                  Stream.succeed("DRAFT_NEVER_IN_HISTORY"),
                  Stream.fromEffect(
                    Deferred.succeed(draftEmitted, true).pipe(
                      Effect.andThen(Effect.never)
                    )
                  )
                ).pipe(Stream.ensuring(Deferred.succeed(modelStopped, true)));
              }

              return Stream.succeed("Real answer.");
            },
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);
        wire.holdUpgrade(true);

        yield* Queue.offer(input, { event: "eager", text: "Wait a second" });
        yield* wire.opening;
        yield* Deferred.await(draftEmitted);

        yield* Queue.offer(input, {
          event: "resumed",
          text: "Wait a second I meant",
        });
        expect(yield* Queue.take(listening)).toBe(2);
        expect(yield* wire.abandoned).toBe(true);
        expect(yield* Deferred.await(modelStopped)).toBe(true);
        expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(false);

        wire.holdUpgrade(false);
        yield* Queue.offer(input, {
          event: "final",
          text: "Wait a second I meant hello.",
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
            })
          )
        )
      );

      expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(false);
      expect(JSON.stringify(seenMessages.at(-1))).not.toContain(
        "DRAFT_NEVER_IN_HISTORY"
      );
      expect(wire.state().activeSynthesis).toBe(0);

      const draftVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      expect(draftVoice).not.toHaveProperty("ttsFirstFrameMs");
    })
);

it.live(
  "keeps eager ElevenLabs draft silent until matching final commits and drops discarded draft with zero audio or history",
  () =>
    Effect.gen(function* silentEagerUntilCommit() {
      const wire = yield* speechWire;
      const events: (typeof TimingEvent.Type)[] = [];
      const listening = yield* Queue.unbounded<number>();
      const input = yield* Queue.unbounded<typeof Transcript.Type>();
      const seenMessages: unknown[] = [];
      const discardedStarted = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        admitted: call,
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

      yield* Effect.gen(function* run() {
        const session = yield* openCall(call, config);

        const worker = yield* converse(session, parallelConversation).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(TtsProvider, elevenLabs(wire.options)),
          Effect.provideService(LlmProvider, {
            generate: (prompt) => {
              seenMessages.push(Redacted.value(prompt.messages));

              if (prompt.tail.turn === "Matching draft") {
                return Stream.succeed("Committed draft.");
              }

              if (prompt.tail.turn === "Discarded draft") {
                return Stream.succeed("DISCARDED_DRAFT_TEXT").pipe(
                  Stream.onEnd(Deferred.succeed(discardedStarted, true))
                );
              }

              return Stream.succeed("Final replacement.");
            },
          }),
          Effect.forkScoped
        );

        expect(yield* Queue.take(listening)).toBe(1);

        yield* Queue.offer(input, { event: "eager", text: "Matching draft" });
        yield* wire.prepared;
        expect(session.status().phase).toBe("prepared");
        expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(false);
        expect(
          events.some(
            (e) =>
              e.kind === "voice" &&
              e.replyId === 2 &&
              e.ttsFirstFrameMs !== undefined
          )
        ).toBe(false);

        yield* Queue.offer(input, { event: "final", text: "Matching draft" });
        expect(yield* Queue.take(listening)).toBe(2);
        expect(studio.frames.some(({ replyId }) => replyId === 2)).toBe(true);

        yield* Queue.offer(input, { event: "eager", text: "Discarded draft" });
        yield* Deferred.await(discardedStarted);
        expect(studio.frames.some(({ replyId }) => replyId === 3)).toBe(false);

        yield* Queue.offer(input, { event: "final", text: "Actual final" });
        expect(yield* Queue.take(listening)).toBe(3);
        expect(yield* Queue.take(listening)).toBe(4);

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

      expect(studio.frames.some(({ replyId }) => replyId === 3)).toBe(false);
      expect(studio.frames.some(({ replyId }) => replyId === 4)).toBe(true);
      expect(JSON.stringify(seenMessages.at(-1))).not.toContain(
        "DISCARDED_DRAFT_TEXT"
      );

      const committedVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 2
      );

      const discardedVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 3
      );

      const replacementVoice = events.find(
        (e) => e.kind === "voice" && e.replyId === 4
      );

      expect(committedVoice?.kind === "voice" && committedVoice.eager).toBe(
        true
      );
      expect(
        committedVoice?.kind === "voice" && committedVoice.ttsFirstFrameMs
      ).toBeDefined();
      expect(discardedVoice).not.toHaveProperty("ttsFirstFrameMs");
      expect(replacementVoice?.kind === "voice" && replacementVoice.eager).toBe(
        false
      );
      expect(wire.state().activeSynthesis).toBe(0);
    })
);

it.live(
  "delivers more than eight queued text pieces in order after a delayed ElevenLabs upgrade",
  () =>
    Effect.gen(function* manyQueuedPieces() {
      const wire = yield* speechWire;
      wire.holdUpgrade(true);
      const pieces = Array.from({ length: 16 }, (_, i) => `Piece ${i + 1}. `);
      const drained = yield* Deferred.make<boolean>();

      const text = Stream.fromIterable(pieces).pipe(
        Stream.onEnd(Deferred.succeed(drained, true))
      );

      const running = yield* elevenLabs(wire.options)
        .synthesize(config.tts, text)
        .pipe(Stream.runCollect, Effect.forkScoped);

      yield* wire.opening;
      yield* Deferred.await(drained);
      wire.acceptUpgrade();
      const frames = yield* Fiber.join(running);
      expect(frames.length).toBeGreaterThan(0);
      expect(wire.inputs.join(" ")).toBe(
        pieces.map((piece) => piece.trim()).join(" ")
      );
    })
);

it.live(
  "terminates promptly and closes the socket when the text stream dies with a defect after connecting",
  () =>
    Effect.gen(function* defectAfterConnect() {
      const wire = yield* speechWire;

      const text = Stream.concat(
        Stream.succeed("Before defect. "),
        Stream.fromEffect(
          wire.synthesisConnected.pipe(
            Effect.andThen(Effect.die(new Error("model defect")))
          )
        )
      );

      const exit = yield* elevenLabs(wire.options)
        .synthesize(config.tts, text)
        .pipe(Stream.runDrain, Effect.exit, Effect.timeout(2000));

      expect(Exit.isFailure(exit)).toBe(true);

      if (Exit.isFailure(exit)) {
        expect(Cause.hasDies(exit.cause)).toBe(true);
      }

      yield* wire.synthesisClosed;
      expect(wire.state().activeSynthesis).toBe(0);
    })
);

for (const stage of ["before-connect", "after-connect"] as const) {
  it.live(
    `terminates promptly when the text stream interrupts itself ${stage} while external cancel stays a cancel`,
    () =>
      Effect.gen(function* selfInterrupt() {
        const wire = yield* speechWire;

        if (stage === "before-connect") {
          wire.holdUpgrade(true);
        }

        const text =
          stage === "before-connect"
            ? Stream.fromEffect(
                wire.opening.pipe(Effect.andThen(Effect.interrupt))
              )
            : Stream.concat(
                Stream.succeed("Start. "),
                Stream.fromEffect(
                  wire.synthesisConnected.pipe(Effect.andThen(Effect.interrupt))
                )
              );

        const exit = yield* elevenLabs(wire.options)
          .synthesize(config.tts, text)
          .pipe(Stream.runDrain, Effect.exit, Effect.timeout(2000));

        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        }

        if (stage === "before-connect") {
          expect(yield* wire.abandoned.pipe(Effect.timeout(1000))).toBe(true);
        } else {
          yield* wire.synthesisClosed;
        }

        expect(wire.state().activeSynthesis).toBe(0);
      })
  );
}

it.live(
  "sends clone_strength on the Dialogue wire only when cloneStrength is configured",
  () =>
    Effect.gen(function* cloneStrengthWire() {
      const wireAbsent = yield* speechWire;
      yield* Stream.runDrain(
        elevenLabs(wireAbsent.options).synthesize(
          { model: "eleven_v4_turbo", stability: 0.5 },
          Stream.succeed("OK.")
        )
      );
      yield* wireAbsent.synthesisClosed;
      expect(wireAbsent.settings).toEqual([{ stability: 0.5 }]);
      expect(wireAbsent.settings[0]).not.toHaveProperty("clone_strength");
      expect(wireAbsent.settings[0]).not.toHaveProperty("similarity");

      const wireOne = yield* speechWire;
      yield* Stream.runDrain(
        elevenLabs(wireOne.options).synthesize(
          { model: "eleven_v4_turbo", stability: 0.5, cloneStrength: 1 },
          Stream.succeed("OK.")
        )
      );
      yield* wireOne.synthesisClosed;
      expect(wireOne.settings).toEqual([{ stability: 0.5, clone_strength: 1 }]);
      expect(wireOne.settings[0]).not.toHaveProperty("similarity");

      const wireZero = yield* speechWire;
      yield* Stream.runDrain(
        elevenLabs(wireZero.options).synthesize(
          { model: "eleven_v4_turbo", stability: 0.5, cloneStrength: 0 },
          Stream.succeed("OK.")
        )
      );
      yield* wireZero.synthesisClosed;
      expect(wireZero.settings).toEqual([
        { stability: 0.5, clone_strength: 0 },
      ]);
    })
);

it.live(
  "applies gainDb within the -1 dBFS ceiling while keeping word times and lip cues identical",
  () =>
    Effect.gen(function* gainPreservesTimingAndLips() {
      const runWith = Effect.fnUntraced(function* runWith(gainDb?: number) {
        const wire = yield* speechWire;
        wire.sendDialogueNext([
          [100],
          [700, "First second thr"],
          [350, "ee [lau"],
          [100],
          [500, "ghs] four."],
        ]);

        return yield* elevenLabs(wire.options)
          .synthesize(
            gainDb === undefined ? config.tts : { ...config.tts, gainDb },
            Stream.succeed("First second three [laughs] four.")
          )
          .pipe(Stream.runCollect);
      });

      const base = yield* runWith();
      const zero = yield* runWith(0);
      const boosted = yield* runWith(5);
      const hot = yield* runWith(20);

      expect(zero.map((frame) => frame.audio)).toEqual(
        base.map((frame) => frame.audio)
      );

      expect(boosted.flatMap((frame) => frame.words)).toEqual(
        base.flatMap((frame) => frame.words)
      );

      const basePackets = [
        ...lipLine("line").messages([...base, null], "peer"),
      ].map(readPacket);

      const boostedPackets = [
        ...lipLine("line").messages([...boosted, null], "peer"),
      ].map(readPacket);

      expect(boostedPackets.flatMap((packet) => packet.words ?? [])).toEqual(
        basePackets.flatMap((packet) => packet.words ?? [])
      );
      expect(
        boostedPackets.map(({ n, hop, end }) => ({ n, hop, end }))
      ).toEqual(basePackets.map(({ n, hop, end }) => ({ n, hop, end })));

      const peakOf = (frames: typeof base) => {
        let peak = 0;

        for (const frame of frames) {
          const view = new DataView(
            frame.audio.buffer,
            frame.audio.byteOffset,
            frame.audio.byteLength
          );

          for (
            let offset = 0;
            offset + 1 < frame.audio.byteLength;
            offset += 2
          ) {
            peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
          }
        }

        return peak;
      };

      const basePeak = peakOf(base);
      const boostedPeak = peakOf(boosted);
      const hotPeak = peakOf(hot);

      expect(boostedPeak).toBeGreaterThan(basePeak);
      expect(boostedPeak).toBeLessThanOrEqual(PCM_CEILING);
      expect(hotPeak).toBe(PCM_CEILING);
    })
);
