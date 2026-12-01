import { Effect } from "effect";

import { hydrateReader } from "../reader-effect-ui/hydration.js";
import { installReaderTools } from "../web-mcp-boot.js";
import { TubeReaderPage } from "./reader.js";

import "../../../../site/src/rat.css";
import "../reader.css";

installReaderTools();

Effect.runFork(hydrateReader(document, TubeReaderPage));
