import { Layer } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  SetupHelpAccess,
  SetupHelpGuide,
  helpDeskLayer,
  helpGuideForGeneration,
  unconfiguredHelp,
} from "../../src/workshop.js";

const closedHelp = Layer.mergeAll(
  helpDeskLayer(() => {
    throw new Error("These tests never call the help desk.");
  }),
  SetupHelpAccess.configLayer(unconfiguredHelp),
  SecureRandom.layerWebCrypto
);

export const workshopHelpForTest = (generation: string) =>
  Layer.merge(closedHelp, helpGuideForGeneration(generation));

export const workshopHelpWithoutAssets = Layer.merge(
  closedHelp,
  SetupHelpGuide.layer([])
);
