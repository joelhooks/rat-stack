import { Clock, Context, Effect, Layer, Schema } from "effect";

import { TimingEvent } from "./contracts.js";
import type { RecognitionTiming, Transcript, TtsTiming } from "./contracts.js";

const validTimingEvent = Schema.is(TimingEvent);

const maxTimingMs = 2_147_483_647;

const maxPeakLevel = 32_767;

const loudFrameThreshold = 300;

interface TtsMilestones {
  eager?: boolean;
  ttsFirstTextMs?: number;
  ttsConnectedMs?: number;
  ttsFirstAudioMs?: number;
  ttsFirstFrameMs?: number;
}

export interface VoiceTimingRecorder {
  readonly now: () => number;
  readonly recognition: () => {
    readonly observe: (transcript: typeof Transcript.Type) => void;
  };
  readonly model: (
    replyId: number,
    eager?: boolean
  ) => {
    readonly request: () => void;
    readonly firstWord: () => void;
    readonly finish: () => void;
  };
  readonly ttsEager: (replyId: number, eager: boolean) => void;
  readonly ttsFirstText: (replyId: number) => void;
  readonly ttsConnected: (replyId: number) => void;
  readonly ttsFirstAudio: (replyId: number) => void;
  readonly ttsFirstFrame: (replyId: number) => void;
  readonly flushVoice: (replyId: number) => void;
  readonly loudness: () => {
    readonly push: (
      data: Int16Array,
      sampleRate: number,
      channels: number
    ) => void;
  };
  readonly greetingOpen: () => void;
  readonly greetingStart: () => void;
  readonly greetingEnd: () => void;
}

export class VoiceTiming extends Context.Service<
  VoiceTiming,
  VoiceTimingRecorder
>()("@rat-stack/voice/timing/VoiceTiming") {}

const clampMs = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Math.min(maxTimingMs, Math.round(value));
};

export const makeVoiceTiming = Effect.fnUntraced(function* makeVoiceTiming(
  onEvent: (event: typeof TimingEvent.Type) => void
): Effect.fn.Return<VoiceTimingRecorder> {
  const clock = yield* Clock.Clock;
  const origin = clock.monotonicTimeNanosUnsafe();

  const now = () =>
    clampMs(Number(clock.monotonicTimeNanosUnsafe() - origin) / 1e6);

  const emit = (event: typeof TimingEvent.Type) => {
    if (!validTimingEvent(event)) {
      return;
    }

    try {
      onEvent(Object.freeze({ ...event }));
    } catch {
      onEventFailed += 1;
    }
  };

  let onEventFailed = 0;

  const ttsByReply = new Map<number, TtsMilestones>();
  const emittedVoice = new Set<number>();

  const ttsEntry = (replyId: number): TtsMilestones | undefined => {
    if (emittedVoice.has(replyId)) {
      return undefined;
    }

    const existing = ttsByReply.get(replyId);

    if (existing) {
      return existing;
    }

    const created: TtsMilestones = {};
    ttsByReply.set(replyId, created);

    return created;
  };

  const flushVoice = (replyId: number) => {
    if (emittedVoice.has(replyId)) {
      return;
    }

    const entry = ttsByReply.get(replyId);
    ttsByReply.delete(replyId);

    if (
      !entry ||
      (entry.ttsFirstTextMs === undefined &&
        entry.ttsConnectedMs === undefined &&
        entry.ttsFirstAudioMs === undefined &&
        entry.ttsFirstFrameMs === undefined)
    ) {
      return;
    }

    emittedVoice.add(replyId);

    let payload: typeof TtsTiming.Type = {
      kind: "voice",
      replyId,
      eager: entry.eager ?? false,
    };

    if (entry.ttsFirstTextMs !== undefined) {
      payload = { ...payload, ttsFirstTextMs: entry.ttsFirstTextMs };
    }

    if (entry.ttsConnectedMs !== undefined) {
      payload = { ...payload, ttsConnectedMs: entry.ttsConnectedMs };
    }

    if (entry.ttsFirstAudioMs !== undefined) {
      payload = { ...payload, ttsFirstAudioMs: entry.ttsFirstAudioMs };
    }

    if (entry.ttsFirstFrameMs !== undefined) {
      payload = { ...payload, ttsFirstFrameMs: entry.ttsFirstFrameMs };
    }

    emit(payload);
  };

  let greetingOpenedMs: number | undefined;
  let greetingStartMs: number | undefined;
  let greetingEmitted = false;
  let turnLastLoudFrameMs: number | undefined;

  return {
    now,
    recognition: () => {
      let speechStartMs: number | undefined;
      let firstTextMs: number | undefined;
      let eagerMs: number | undefined;

      return {
        observe(transcript) {
          const at = now();
          speechStartMs ??= at;

          if (firstTextMs === undefined && transcript.text.trim().length > 0) {
            firstTextMs = at;
          }

          if (transcript.event === "eager") {
            eagerMs = at;
          }

          if (transcript.event === "final") {
            let payload: typeof RecognitionTiming.Type = {
              kind: "recognition",
              speechStartMs,
              finalMs: at,
              eager: eagerMs !== undefined,
            };

            if (firstTextMs !== undefined) {
              payload = { ...payload, firstTextMs };
            }

            if (eagerMs !== undefined) {
              payload = { ...payload, eagerMs };
            }

            if (turnLastLoudFrameMs !== undefined) {
              payload = { ...payload, lastLoudFrameMs: turnLastLoudFrameMs };
            }

            emit(payload);
            speechStartMs = undefined;
            firstTextMs = undefined;
            eagerMs = undefined;
            turnLastLoudFrameMs = undefined;
          }
        },
      };
    },
    model: (replyId, eager = false) => {
      let requestMs: number | undefined;
      let firstWordMs: number | undefined;
      let emitted = false;

      const finish = () => {
        if (emitted || requestMs === undefined) {
          return;
        }

        emitted = true;

        const payload =
          firstWordMs === undefined
            ? {
                kind: "model" as const,
                replyId,
                eager,
                modelRequestMs: requestMs,
              }
            : {
                kind: "model" as const,
                replyId,
                eager,
                modelRequestMs: requestMs,
                modelFirstWordMs: firstWordMs,
              };

        emit(payload);
      };

      return {
        request() {
          requestMs ??= now();
        },
        firstWord() {
          if (firstWordMs === undefined) {
            requestMs ??= now();
            firstWordMs = now();
            finish();
          }
        },
        finish,
      };
    },
    ttsEager: (replyId, eager) => {
      const entry = ttsEntry(replyId);

      if (entry) {
        entry.eager = eager;
      }
    },
    ttsFirstText: (replyId) => {
      const entry = ttsEntry(replyId);

      if (entry) {
        entry.ttsFirstTextMs ??= now();
      }
    },
    ttsConnected: (replyId) => {
      const entry = ttsEntry(replyId);

      if (entry) {
        entry.ttsConnectedMs ??= now();
      }
    },
    ttsFirstAudio: (replyId) => {
      const entry = ttsEntry(replyId);

      if (entry) {
        entry.ttsFirstAudioMs ??= now();
      }
    },
    ttsFirstFrame: (replyId) => {
      const entry = ttsEntry(replyId);

      if (entry) {
        entry.ttsFirstFrameMs ??= now();
        flushVoice(replyId);
      }
    },
    flushVoice,
    loudness: () => {
      let windowStartMs: number | undefined;
      let peak = 0;
      let samples = 0;
      let windowLastLoudFrameMs: number | undefined;

      return {
        push(data, sampleRate, channels) {
          if (data.length === 0 || sampleRate <= 0 || channels <= 0) {
            return;
          }

          const at = now();
          windowStartMs ??= at;
          let framePeak = 0;

          for (const sample of data) {
            const magnitude = sample < 0 ? -sample : sample;

            if (magnitude > framePeak) {
              framePeak = magnitude;
            }
          }

          if (framePeak > peak) {
            peak = framePeak;
          }

          if (framePeak >= loudFrameThreshold) {
            windowLastLoudFrameMs = at;
            turnLastLoudFrameMs = at;
          }

          samples += data.length;
          const oneSecondSamples = sampleRate * channels;

          if (samples >= oneSecondSamples || at - windowStartMs >= 1000) {
            const base = {
              kind: "loudness" as const,
              atMs: at,
              peak: Math.min(maxPeakLevel, peak),
            };

            emit(
              windowLastLoudFrameMs === undefined
                ? base
                : { ...base, lastLoudFrameMs: windowLastLoudFrameMs }
            );
            peak = 0;
            samples = 0;
            windowStartMs = at;
            windowLastLoudFrameMs = undefined;
          }
        },
      };
    },
    greetingOpen: () => {
      greetingOpenedMs ??= now();
    },
    greetingStart: () => {
      greetingStartMs ??= now();
    },
    greetingEnd: () => {
      if (greetingEmitted) {
        return;
      }

      greetingEmitted = true;
      const endMs = now();
      const startMs = greetingStartMs ?? greetingOpenedMs ?? endMs;

      emit({
        kind: "greeting",
        greetingStartMs: startMs,
        greetingEndMs: endMs,
      });
    },
  };
});

export const voiceTiming = (
  onEvent: (event: typeof TimingEvent.Type) => void
): Layer.Layer<VoiceTiming> =>
  Layer.effect(VoiceTiming, makeVoiceTiming(onEvent));
