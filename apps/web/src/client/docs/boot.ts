import { Effect } from "effect";

import { installReaderTools } from "../web-mcp-boot.js";
import { hydrateDocs } from "./hydration.js";

export const bootDocs = (page: Document) =>
  Effect.sync(installReaderTools).pipe(Effect.andThen(hydrateDocs(page)));
