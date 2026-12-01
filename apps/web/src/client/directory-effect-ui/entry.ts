import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateDirectory } from "./hydration.js";
import { directoryRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(hydrateDirectory(document), directoryRootId);
