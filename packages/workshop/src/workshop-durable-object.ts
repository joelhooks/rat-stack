import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";

import type { WorkshopBindings } from "./bindings.js";
import { workshopDirectoryForGeneration } from "./workshop-directory.js";
import { workshopHelpLive } from "./workshop-help/live.js";
import { workshopMcpForward } from "./workshop-mcp-loader.js";

export const defineLegacyMcp = <Session>({
  generation,
  workerAssetsLayer,
  legacySessionFetch,
}: WorkshopBindings<Session>) => {
  class WorkshopLegacyMcp extends Cloudflare.DurableObject<WorkshopLegacyMcp>()(
    "WorkshopLegacyMcp",
    Effect.gen(function* makeWorkshopLegacyMcp() {
      const state = yield* Cloudflare.DurableObjectState;

      const forward = yield* workshopMcpForward.pipe(
        Effect.provide(
          Layer.provide(
            Layer.merge(
              workshopDirectoryForGeneration(generation),
              workshopHelpLive(generation)
            ),
            workerAssetsLayer
          )
        )
      );

      // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
      return legacySessionFetch({
        forward,
        storage: {
          load: state.storage.get<Session>("session"),
          save: (stored) => state.storage.put("session", stored),
        },
      });
    })
  ) {}

  return WorkshopLegacyMcp;
};
