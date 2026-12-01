import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateDocs } from "./hydration.js";
import { docsRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(hydrateDocs(document), docsRootId);
