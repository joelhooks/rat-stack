import { Context } from "effect";

import type { RatAffectPacket } from "./contracts.js";

export class AvatarSink extends Context.Service<
  AvatarSink,
  {
    readonly affect: (
      replyId: number,
      packet: typeof RatAffectPacket.Type
    ) => void;
    readonly lips: (
      replyId: number,
      packet: Uint8Array,
      signal?: AbortSignal
    ) => void | Promise<void>;
    readonly clear: (replyId: number) => void;
  }
>()("@rat-stack/voice/avatar-sink/AvatarSink") {}
