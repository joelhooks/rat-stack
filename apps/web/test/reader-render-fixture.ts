import { Effect } from "effect";

import { compileLegacyReaderPage } from "../scripts/reader-effect-ui-legacy.js";
import type { ReaderPageFlags } from "../src/client/reader/model.js";
import { renderEffectUiReader } from "../src/server/reader-effect-ui-page.js";

export const readerTestAssets = {
  entryScript: "/assets/reader.js",
  modulePreloads: [],
  stylesheets: [],
};

export const renderReaderFixture = Effect.fnUntraced(
  function* renderReaderFixture(page: ReaderPageFlags) {
    const prepared =
      page.blocks.length === 0 ? page : yield* compileLegacyReaderPage(page);

    return yield* renderEffectUiReader(prepared, readerTestAssets);
  }
);
