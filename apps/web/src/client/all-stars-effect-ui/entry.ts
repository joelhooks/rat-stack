import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateAllStars } from "./hydration.js";
import { allStarsRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(hydrateAllStars(document), allStarsRootId);
