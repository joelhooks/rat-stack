import { toMcp } from "@alchemy.run/domain/Ai";
import { Effect, Layer } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { LedgerConfig } from "./ledger.js";
import {
  CurrentSpeaker,
  RequireSpeaker,
  SharedApi,
  SharedModels,
} from "./shared-model.js";
import { EventFile, sqlitePlatform } from "./sqlite-host.js";

const answers = toMcp(SharedApi, {
  expose: [
    "ReleaseRegion",
    "LendRegion",
    "AgreeSeam",
    "DeclineRequest",
    "CloseNote",
    "CheckIn",
  ],
});

export const sharingTools = (config: typeof LedgerConfig.Type) => {
  const speaker = Layer.succeed(
    RequireSpeaker,
    RequireSpeaker.of((work) =>
      Effect.provideService(work, CurrentSpeaker, {
        name: config.agent,
        directs: config.directs ?? false,
      })
    )
  );

  const models = SharedModels.layer(Layer.empty).pipe(
    Layer.provide(sqlitePlatform),
    Layer.provide(EventFile.layer(config.file)),
    Layer.provide(SecureRandom.layerWebCrypto)
  );

  return answers.pipe(Layer.provide(Layer.mergeAll(speaker, models)));
};
