import { bootEffectUiPage } from "../dev-overlay-boot.js";
import { bootDocs } from "./boot.js";
import { docsRootId } from "./model.js";

import "../../../../site/src/rat.css";
import "../reader.css";

bootEffectUiPage(bootDocs(document), docsRootId);
