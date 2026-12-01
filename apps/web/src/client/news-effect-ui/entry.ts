import { Effect } from "effect";

import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateNews } from "./hydration.js";
import { newsRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

bootEffectUiPage(
  hydrateNews(document).pipe(
    Effect.scoped,
    Effect.tapCause((cause) => Effect.logError("News hydration failed", cause))
  ),
  newsRootId
);
