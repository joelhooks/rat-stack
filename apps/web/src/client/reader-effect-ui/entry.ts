import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateReader } from "./hydration.js";
import { readerRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(hydrateReader(document), readerRootId);
