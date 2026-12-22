import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Effect } from "effect";

import DecisionWorker from "./decision-worker.ts";

export const decisionWorkerEntry = {
  build: {},
  directory: "dist/startup-decision",
  main: new URL("decision-worker.ts", import.meta.url).href,
};

export const decisionStack = Effect.fn("decisionStack")(
  function* decisionStack() {
    const stage = yield* Stage;
    const decision = yield* DecisionWorker.pipe(retain(stage === "prod"));

    return { decision, decisionUrl: decision.url };
  }
);
