import { Context } from "effect";
import type { Stream } from "effect";

import type { AudioFrame, TtsProfile } from "./contracts.js";
import type { CallRefused } from "./errors.js";

export class TtsProvider extends Context.Service<
  TtsProvider,
  {
    readonly synthesize: (
      profile: typeof TtsProfile.Type,
      text: Stream.Stream<string, CallRefused>
    ) => Stream.Stream<typeof AudioFrame.Type, CallRefused>;
  }
>()("@rat-stack/voice/tts-provider/TtsProvider") {}
