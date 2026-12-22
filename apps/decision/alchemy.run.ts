import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Alchemy from "alchemy";
import { Effect, Layer } from "effect";

import { decisionStack } from "./src/stack.ts";

export default Alchemy.Stack(
  "DecisionStack",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    state: Cloudflare.state({ workerName: "alchemy-state-store-decision" }),
  },
  Effect.gen(function* stack() {
    const { decisionUrl } = yield* decisionStack();

    return { decisionUrl };
  })
);
