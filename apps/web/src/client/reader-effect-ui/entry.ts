import { Effect } from "effect";

import { installOverlay } from "#devtools-overlay";

import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateReader } from "./hydration.js";

import "../../../../site/src/rat.css";
import "../reader.css";

if (document.location.pathname === "/") {
  installOverlay();
}

installReaderTools();

Effect.runFork(hydrateReader(document));
