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
import type { RemoteAudioTrack } from "@livekit/rtc-node";
import { Effect, Redacted, Stream } from "effect";

import type { Transcript } from "./contracts.js";
import { CallRefused } from "./errors.js";
import { SttProvider, TtsProvider } from "./ports.js";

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

const logger = () => {
  if (!loggerOptions()) {
    initializeLogger({ pretty: false, level: "silent" });
  }
};

const transcripts = () => {
  let eager = false;

  return (event: stt.SpeechEvent): (typeof Transcript.Type)[] => {
    const text = event.alternatives?.[0]?.text ?? "";
    const { type } = event;

    if (type === stt.SpeechEventType.START_OF_SPEECH) {
      eager = false;

      return [{ event: "resumed", text }];
    }

    if (type === stt.SpeechEventType.PREFLIGHT_TRANSCRIPT) {
      eager = true;

      return [{ event: "eager", text }];
    }

    if (type === stt.SpeechEventType.INTERIM_TRANSCRIPT) {
      const resumed = eager;
      eager = false;

      return [{ event: resumed ? "resumed" : "interim", text }];
    }

    if (type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
      eager = false;

      return [{ event: "final", text }];
    }

    return [];
  };
};

export const flux = (track: RemoteAudioTrack, options: SpeechOptions) =>
  SttProvider.of({
    listen: (profile) =>
      Stream.unwrap(
        Effect.gen(function* listen() {
          if (profile.model !== "flux") {
            return yield* recognition();
          }

          logger();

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
          const stream = provider.stream({ connOptions });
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
          const frames = new AudioStream(track, 16_000, 1);

          const pump = Stream.fromAsyncIterable(frames, recognition).pipe(
            Stream.runForEach((frame) =>
              Effect.try({
                try: () => {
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

const dialogueSettings = (stability: number): VoiceSettings =>
  // @ts-expect-error -- The SDK types require similarity_boost even for Dialogue. Leaving it absent omits similarity on the wire.
  ({ stability });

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
            baseURL: options.elevenLabsBase ?? "https://api.elevenlabs.io/v1",
          } as const;

          const provider = new TTS(
            profile.model === "eleven_v4_turbo"
              ? {
                  ...settings,
                  voiceSettings: dialogueSettings(profile.stability),
                }
              : settings
          );

          let failed = false;
          provider.on("error", () => {
            failed = true;
          });
          const stream = provider.stream({ connOptions });
          yield* Effect.addFinalizer(() =>
            Effect.promise(() => provider.close())
          );

          const input = yield* Stream.toReadableStreamEffect(
            text.pipe(
              Stream.catch(() => {
                failed = true;

                return Stream.empty;
              })
            )
          );

          stream.updateInputStream(input);

          return Stream.fromAsyncIterable(stream, synthesis).pipe(
            Stream.filter(
              (item) => item !== tts.SynthesizeStream.END_OF_STREAM
            ),
            Stream.map(({ frame, timedTranscripts }) => ({
              audio: new Uint8Array(
                frame.data.buffer,
                frame.data.byteOffset,
                frame.data.byteLength
              ),
              sampleRate: frame.sampleRate,
              channels: frame.channels,
              words: (timedTranscripts ?? []).flatMap(
                ({ text: word, startTime, endTime }) =>
                  startTime === undefined || endTime === undefined
                    ? []
                    : [{ text: word, startTime, endTime }]
              ),
            })),
            Stream.onEnd(
              Effect.suspend(() =>
                failed || stream.error ? Effect.fail(synthesis()) : Effect.void
              )
            )
          );
        })
      ),
  });
