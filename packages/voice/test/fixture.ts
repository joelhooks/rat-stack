import { Effect } from "effect";

import { Caller } from "../src/contracts.js";
import type { Call, VoiceConfig } from "../src/contracts.js";
import { openCall } from "../src/session.js";
import { recordingStudio } from "../src/testing.js";

export const call = {
  room: "example",
  connection: "connection_a",
  caller: Caller.cases.WebRtc.make({ caller: "caller_a" }),
} as const satisfies typeof Call.Type;

export const config = {
  allowlist: ["caller_a"],
  debounceMs: 20,
  recallTtlMs: 100,
  maxPendingBatches: 64,
  affectTtlMs: 700,
  stt: { model: "flux", eagerEotThreshold: 0.4, eotThreshold: 0.7 },
  tts: { model: "eleven_v4_turbo", stability: 0.5 },
} as const satisfies typeof VoiceConfig.Type;

export const turn = { text: "Check the forecast", revision: "r1" };

export const batch = (value: number) => ({
  audio: Uint8Array.of(value, 0),
  sampleRate: 16_000,
  channels: 1,
  lips: Uint8Array.of(value),
  expressions: ["laugh"] as const,
});

export const listen = Effect.fnUntraced(function* listen(
  recording: Parameters<typeof recordingStudio>[0] = {},
  request: typeof Call.Type = call
) {
  const studio = recordingStudio({ admitted: call, ...recording });

  const session = yield* openCall(request, config).pipe(
    Effect.provide(studio.layer)
  );

  yield* session.skipGreeting();

  return { session, studio };
});
