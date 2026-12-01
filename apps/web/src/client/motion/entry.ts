import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { hydrateReader } from "../reader-effect-ui/hydration.js";
import { readerRootId } from "../reader-effect-ui/model.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { MotionReaderPage } from "./reader.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(hydrateReader(document, MotionReaderPage), readerRootId);
