import { Effect, Layer } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { readSetupHelpSettings, SetupHelpAccess } from "./capabilities.js";
import type { SetupHelpSettings } from "./capabilities.js";
import { HELP_DESK_INSTANCE, helpDeskLayer } from "./desk.js";
import type { HelpDeskStub } from "./desk.js";
import { helpGuideForGeneration } from "./guide.js";
import { WorkshopHelpDesk } from "./help-desk-durable-object.js";

export const workshopHelpLayer = (
  desk: () => HelpDeskStub,
  access: SetupHelpSettings,
  generation: string
) =>
  Layer.mergeAll(
    helpDeskLayer(desk),
    SetupHelpAccess.configLayer(access),
    helpGuideForGeneration(generation),
    SecureRandom.layerWebCrypto
  );

export type WorkshopHelpServices = Layer.Success<
  ReturnType<typeof workshopHelpLayer>
>;

export const workshopHelpLive = (generation: string) =>
  Layer.unwrap(
    Effect.gen(function* bindWorkshopHelp() {
      const desks = yield* WorkshopHelpDesk;
      const access = yield* readSetupHelpSettings;

      return workshopHelpLayer(
        () => desks.getByName(HELP_DESK_INSTANCE),
        access,
        generation
      );
    })
  );
