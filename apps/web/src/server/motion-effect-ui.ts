import { MotionReaderPage } from "../client/motion/reader.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import type { EffectUiAssets } from "./reader-document.js";
import { renderEffectUiReader } from "./reader-effect-ui-page.js";

export const renderMotionReader = (
  page: ReaderPageFlags,
  assets: typeof EffectUiAssets.Type
) => renderEffectUiReader(page, assets, MotionReaderPage);
