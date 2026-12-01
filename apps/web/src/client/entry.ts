import { Runtime } from "foldkit";

import { view } from "../features/reader.js";
import { bootDevOverlay } from "./dev-overlay-boot.js";
import { DocumentQueries } from "./docs/queries.js";
import { browserInit } from "./reader/init.js";
import { Model, ReaderFlags } from "./reader/model.js";
import { subscriptions } from "./reader/subscriptions.js";
import { update } from "./reader/update.js";
import { installReaderTools } from "./web-mcp-boot.js";

import "../../../site/src/rat.css";
import "./reader.css";

const application = Runtime.makeApplication({
  Flags: ReaderFlags,
  Model,
  container: document.querySelector("#root"),
  devTools: false,
  init: browserInit,
  resources: DocumentQueries.layer,
  subscriptions,
  update,
  view,
});

installReaderTools();

Runtime.hydrate(application);

bootDevOverlay();
