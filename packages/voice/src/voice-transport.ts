import { Context } from "effect";
import type { Effect } from "effect";

import type { Call, MediaBatch } from "./contracts.js";
import type { CallRefused } from "./errors.js";

export class VoiceTransport extends Context.Service<
  VoiceTransport,
  {
    readonly verifyAndReserve: (
      call: typeof Call.Type
    ) => Effect.Effect<boolean, CallRefused>;
    readonly connected: () => boolean;
    readonly ready: (
      replyId: number,
      frame: typeof MediaBatch.Type
    ) => Effect.Effect<void, CallRefused>;
    readonly play: (
      replyId: number,
      frame: Pick<typeof MediaBatch.Type, "audio" | "sampleRate" | "channels">
    ) => void;
    readonly queuedMs: (replyId: number) => number;
    readonly drained: (replyId: number) => Effect.Effect<void, CallRefused>;
    readonly clear: (replyId: number) => void;
  }
>()("@rat-stack/voice/voice-transport/VoiceTransport") {}
