import { Context } from "effect";
import type { Stream } from "effect";

import type { SttProfile, Transcript } from "./contracts.js";
import type { CallRefused } from "./errors.js";

export class SttProvider extends Context.Service<
  SttProvider,
  {
    readonly listen: (
      profile: typeof SttProfile.Type
    ) => Stream.Stream<typeof Transcript.Type, CallRefused>;
  }
>()("@rat-stack/voice/stt-provider/SttProvider") {}
