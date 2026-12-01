import type { ReaderPageFlags } from "../src/client/reader/model.js";
import { renderEffectUiReader } from "../src/server/reader-effect-ui-page.js";

export const readerTestAssets = {
  entryScript: "/assets/reader.js",
  modulePreloads: [],
  stylesheets: [],
};

export const renderReaderFixture = (page: ReaderPageFlags) =>
  renderEffectUiReader(page, readerTestAssets);
