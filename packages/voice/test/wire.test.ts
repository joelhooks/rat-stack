import { expect, it } from "@effect/vitest";
import { Effect, Stream } from "effect";

import { elevenLabs } from "../src/livekit.js";
import { config } from "./fixture.js";
import { speechWire } from "./wire.js";

it.live(
  "receives aligned mono PCM from the Dialogue WebSocket with logging disabled",
  () =>
    Effect.gen(function* dialogue() {
      const wire = yield* speechWire;

      const frames = yield* Stream.runCollect(
        elevenLabs(wire.options).synthesize(config.tts, Stream.succeed("OK."))
      );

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
