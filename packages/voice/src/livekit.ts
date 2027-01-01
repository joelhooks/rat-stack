import { Effect, Option } from "effect";

import type { Call, VoiceConfig } from "./contracts.js";
import { converse } from "./conversation.js";
import type { Conversation } from "./conversation.js";
import { CallRefused } from "./errors.js";
import { elevenLabs, flux } from "./livekit-speech.js";
import type { SpeechOptions } from "./livekit-speech.js";
import { liveKitTransport } from "./livekit-transport.js";
import type { RoomBinding } from "./livekit-transport.js";
import { SttProvider, TtsProvider, VoiceTransport } from "./ports.js";
import { openCall } from "./session.js";
import { VoiceTiming } from "./timing.js";

export { elevenLabs, flux } from "./livekit-speech.js";

export { lipTopic } from "./lip-sender.js";

export { liveKitTransport } from "./livekit-transport.js";

export type { Conversation } from "./conversation.js";

export type { RoomBinding } from "./livekit-transport.js";

export type { SpeechOptions } from "./livekit-speech.js";

export const openLiveKitCall = Effect.fn("Voice.openLiveKitCall")(
  function* openLiveKitCall(
    binding: RoomBinding,
    request: typeof Call.Type,
    config: typeof VoiceConfig.Type,
    speech: SpeechOptions
  ) {
    if (
      binding.room.name !== request.room ||
      binding.peer.identity !== request.connection ||
      config.stt.model !== "flux" ||
      (config.tts.model !== "eleven_v4_turbo" &&
        config.tts.model !== "eleven_flash_v2_5")
    ) {
      return yield* new CallRefused({ reason: "invalid" });
    }

    const timing = yield* Effect.serviceOption(VoiceTiming);
    const { transport, disconnected } = yield* liveKitTransport(binding);

    const session = yield* openCall(request, config).pipe(
      Effect.provideService(VoiceTransport, transport)
    );

    yield* disconnected.pipe(
      Effect.andThen(Effect.orDie(session.close())),
      Effect.forkScoped
    );

    const run = (options: Conversation) => {
      const work = converse(session, options).pipe(
        Effect.provideService(SttProvider, flux(binding.input, speech)),
        Effect.provideService(TtsProvider, elevenLabs(speech))
      );

      return Option.isSome(timing)
        ? Effect.provideService(work, VoiceTiming, timing.value)
        : work;
    };

    return { session, run };
  }
);
