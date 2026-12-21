import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";

import StewardWorker from "./steward-worker.ts";

export const stewardWorkerEntry = {
  build: {},
  directory: "dist/startup-steward",
  main: new URL("steward-worker.ts", import.meta.url).href,
};

export const stewardStack = Effect.fn("stewardStack")(function* stewardStack() {
  const stage = yield* Stage;
  const steward = yield* StewardWorker.pipe(retain(stage === "prod"));

  return { steward, stewardUrl: steward.url };
});
