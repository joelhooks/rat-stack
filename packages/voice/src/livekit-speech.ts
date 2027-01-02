import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import type { ChannelListener } from "node:diagnostics_channel";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Both SDK plugins own the HTTP upgrade. Only the Node ClientRequest exposes an in-flight handshake for cancellation.
import { ClientRequest } from "node:http";

import {
  DEFAULT_API_CONNECT_OPTIONS,
  initializeLogger,
  loggerOptions,
  stt,
  tts,
} from "@livekit/agents";
import { STTv2 } from "@livekit/agents-plugin-deepgram";
import { TTS } from "@livekit/agents-plugin-elevenlabs";
import type { VoiceSettings } from "@livekit/agents-plugin-elevenlabs";
import { AudioStream } from "@livekit/rtc-node";
import type { LocalAudioTrack, RemoteAudioTrack } from "@livekit/rtc-node";
import {
  Context,
  Deferred,
  Effect,
  Option,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import type { Cause } from "effect";

import type { Transcript } from "./contracts.js";
import { CallRefused } from "./errors.js";
import { firstClauseTokenizer } from "./first-clause.js";
import { applyPcmGain } from "./pcm-gain.js";
import { SttProvider, TtsProvider } from "./ports.js";
import { speechWords } from "./speech-words.js";
import { TimingReply } from "./timing-reply.js";
import { readVoiceTiming } from "./timing.js";

export interface SpeechOptions {
  readonly recognitionKey: Redacted.Redacted;
  readonly synthesisKey: Redacted.Redacted;
  readonly voice: Redacted.Redacted;
  readonly fluxEndpoint?: string;
  readonly elevenLabsBase?: string;
}

const recognition = () => new CallRefused({ reason: "recognition" });

const synthesis = () => new CallRefused({ reason: "synthesis" });

const connOptions = { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 };

const createdRequest = Schema.is(
  Schema.Struct({ request: Schema.instanceOf(ClientRequest) })
);

const connect = Effect.fnUntraced(function* connect<A>(
  open: (
    upgraded: Effect.Effect<boolean, CallRefused>
  ) => Effect.Effect<A, CallRefused>,
  refused: () => CallRefused
) {
  const owner = new AsyncLocalStorage<boolean>();
  const created = channel("http.client.request.created");
  const ready = yield* Deferred.make<boolean, CallRefused>();
  let pending: ClientRequest | undefined;

  const observe: ChannelListener = (message) => {
    if (
      owner.getStore() !== true ||
      !createdRequest(message) ||
      message.request.getHeader("upgrade") !== "websocket"
    ) {
      return;
    }

    pending = message.request;
    pending.once("upgrade", () => {
      pending = undefined;
      Deferred.doneUnsafe(ready, Effect.succeed(true));
    });
    pending.once("close", () => {
      Deferred.doneUnsafe(ready, Effect.fail(refused()));
    });
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      created.unsubscribe(observe);
      owner.disable();
      pending?.destroy();
    })
  );
  created.subscribe(observe);
  const opening = owner.run(true, () => open(Deferred.await(ready)));

  return yield* opening.pipe(
    Effect.timeoutOrElse({
      duration: connOptions.timeoutMs,
      orElse: () => Effect.fail(refused()),
    })
  );
}, Effect.scoped);

const logger = () => {
  if (!loggerOptions()) {
    initializeLogger({ pretty: false, level: "silent" });
  }
};

const transcripts = () => {
  let eager: string | undefined;

  return (event: stt.SpeechEvent): (typeof Transcript.Type)[] => {
    const text = event.alternatives?.[0]?.text ?? "";
    const { type } = event;

    if (type === stt.SpeechEventType.START_OF_SPEECH) {
      eager = undefined;

      return [{ event: "resumed", text }];
    }

    if (type === stt.SpeechEventType.PREFLIGHT_TRANSCRIPT) {
      eager = text;

      return [{ event: "eager", text }];
    }

    if (type === stt.SpeechEventType.INTERIM_TRANSCRIPT) {
      const resumed = eager !== undefined && text !== eager;

      if (resumed) {
        eager = undefined;
      }

      return [{ event: resumed ? "resumed" : "interim", text }];
    }

    if (type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
      eager = undefined;

      return [{ event: "final", text }];
    }

    return [];
  };
};

export const flux = (
  track: LocalAudioTrack | RemoteAudioTrack,
  options: SpeechOptions
) =>
  SttProvider.of({
    listen: (profile) =>
      Stream.unwrap(
        Effect.gen(function* listen() {
          if (profile.model !== "flux") {
            return yield* recognition();
          }

          logger();

          const frames = yield* Effect.acquireRelease(
            Effect.sync(() => new AudioStream(track, 16_000, 1)),
            (audio) =>
              audio.locked
                ? Effect.void
                : Effect.promise(() => audio.cancel()).pipe(Effect.ignore)
          );

          const provider = new STTv2({
            apiKey: Redacted.value(options.recognitionKey),
            mipOptOut: true,
            sampleRate: 16_000,
            eagerEotThreshold: profile.eagerEotThreshold,
            eotThreshold: profile.eotThreshold,
            endpointUrl:
              options.fluxEndpoint ?? "wss://api.deepgram.com/v2/listen",
          });

          const failure = recognition();
          let failed = false;
          provider.on("error", () => {
            failed = true;
          });

          const stream = yield* connect((upgraded) => {
            const listening = provider.stream({ connOptions });

            return upgraded.pipe(
              Effect.as(listening),
              Effect.onError(() =>
                Effect.sync(() => {
                  listening.close();
                })
              )
            );
          }, recognition);

          let ended = false;

          const end = () => {
            if (ended || failed || stream.terminalError) {
              return;
            }

            ended = true;
            stream.flush();
            stream.endInput();
          };

          const output = Stream.fromAsyncIterable(stream, recognition);
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* drain() {
              end();
              yield* Stream.runDrain(output).pipe(
                Effect.timeoutOption(connOptions.timeoutMs),
                Effect.ignore,
                Effect.ensuring(
                  Effect.sync(() => {
                    stream.close();
                  })
                )
              );
              yield* Effect.promise(() => provider.close());
            })
          );

          const timing = Option.getOrUndefined(yield* readVoiceTiming);

          const loudness = timing?.loudness();

          const pump = Stream.fromAsyncIterable(frames, recognition).pipe(
            Stream.runForEach((frame) =>
              Effect.try({
                try: () => {
                  loudness?.push(frame.data, frame.sampleRate, frame.channels);
                  stream.pushFrame(frame);
                },
                catch: recognition,
              })
            ),
            Effect.andThen(Effect.sync(end))
          );

          const route = transcripts();

          return output.pipe(
            Stream.mergeEffect(pump),
            Stream.map(route),
            Stream.flattenIterable,
            Stream.onEnd(
              Effect.suspend(() =>
                failed || stream.terminalError
                  ? Effect.fail(failure)
                  : Effect.void
              )
            )
          );
        })
      ),
  });

const dialogueSettings = (
  stability: number,
  cloneStrength?: number
): VoiceSettings => {
  const voiceSettings =
    cloneStrength === undefined
      ? { stability }
      : { stability, clone_strength: cloneStrength };

  // @ts-expect-error -- The SDK types require similarity_boost even for Dialogue. Leaving it absent omits similarity on the wire.
  return voiceSettings;
};

export const elevenLabs = (options: SpeechOptions) =>
  TtsProvider.of({
    synthesize: (profile, text) =>
      Stream.unwrap(
        Effect.gen(function* synthesize() {
          if (
            profile.model !== "eleven_v4_turbo" &&
            profile.model !== "eleven_flash_v2_5"
          ) {
            return yield* synthesis();
          }

          logger();

          const settings = {
            apiKey: Redacted.value(options.synthesisKey),
            voiceId: Redacted.value(options.voice),
            model: profile.model,
            encoding: "pcm_16000",
            enableLogging: false,
            syncAlignment: true,
            wordTokenizer: firstClauseTokenizer(),
            baseURL: options.elevenLabsBase ?? "https://api.elevenlabs.io/v1",
          } as const;

          const provider = new TTS(
            profile.model === "eleven_v4_turbo"
              ? {
                  ...settings,
                  voiceSettings: dialogueSettings(
                    profile.stability,
                    profile.cloneStrength
                  ),
                }
              : settings
          );

          let failure: CallRefused | undefined;
          provider.on("error", () => {
            failure ??= synthesis();
          });

          const buffer = yield* Queue.unbounded<string, Cause.Done>();
          const inputFailure = yield* Deferred.make<never, CallRefused>();

          yield* Effect.addFinalizer(() =>
            Effect.promise(() => provider.close()).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  Queue.endUnsafe(buffer);
                })
              )
            )
          );

          const timing = Option.getOrUndefined(yield* readVoiceTiming);

          const replyId = Option.getOrUndefined(
            yield* Effect.serviceOption(TimingReply)
          );

          yield* text.pipe(
            Stream.runForEach((chunk) => Queue.offer(buffer, chunk)),
            Effect.andThen(Queue.end(buffer)),
            Effect.onError((cause) => Deferred.failCause(inputFailure, cause)),
            Effect.forkScoped
          );

          const opening = connect(() => {
            const connection = provider.currentConnection();

            const connecting = Effect.tryPromise({
              try: () => connection,
              catch: synthesis,
            });

            return connecting.pipe(
              Effect.onInterrupt(() =>
                connecting.pipe(
                  Effect.flatMap((opened) =>
                    Effect.promise(() => opened.close())
                  ),
                  Effect.ignore,
                  Effect.forkDetach
                )
              )
            );
          }, synthesis);

          yield* Effect.raceFirst(opening, Deferred.await(inputFailure));

          if (Deferred.isDoneUnsafe(inputFailure)) {
            return yield* Deferred.await(inputFailure);
          }

          if (replyId !== undefined) {
            timing?.ttsConnected(replyId);
          }

          const stream = provider.stream({ connOptions });
          const signal = yield* Effect.abortSignal;

          const input = Stream.toReadableStreamWith(
            Stream.fromQueue(buffer).pipe(
              Stream.takeWhile(() => !Deferred.isDoneUnsafe(inputFailure))
            ),
            Context.empty(),
            { signal }
          );

          stream.updateInputStream(input);

          const gainDb = profile.gainDb ?? 0;

          return Stream.fromAsyncIterable(stream, synthesis).pipe(
            Stream.interruptWhen(Deferred.await(inputFailure)),
            Stream.filter(
              (item) => item !== tts.SynthesizeStream.END_OF_STREAM
            ),
            Stream.map(({ frame, timedTranscripts }) => ({
              audio: applyPcmGain(
                new Uint8Array(
                  frame.data.buffer,
                  frame.data.byteOffset,
                  frame.data.byteLength
                ),
                gainDb
              ),
              sampleRate: frame.sampleRate,
              channels: frame.channels,
              words: speechWords(timedTranscripts),
            })),
            Stream.onEnd(
              Effect.suspend(() =>
                failure || stream.error
                  ? Effect.fail(failure ?? synthesis())
                  : Effect.void
              )
            )
          );
        })
      ),
  });
