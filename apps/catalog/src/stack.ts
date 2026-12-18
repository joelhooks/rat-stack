import type * as Cloudflare from "@alchemy.run/cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Effect } from "effect";

import CatalogWorker, { catalogEnvironment } from "./CatalogWorker.ts";

export const catalogWorkerEntry = {
  build: {},
  directory: "dist/startup-catalog",
  main: new URL("CatalogWorker.ts", import.meta.url).href,
};

export const catalogStack = Effect.fn("catalogStack")(function* catalogStack(
  site: Cloudflare.Worker
) {
  const stage = yield* Stage;
  const catalog = yield* CatalogWorker.pipe(retain(stage === "prod"));
  const env = yield* catalogEnvironment;

  yield* site.bind`${catalog}`({
    bindings: [
      { name: "CATALOG", service: catalog.workerName, type: "service" },
    ],
    env,
  });

  return { catalogUrl: catalog.url };
});
