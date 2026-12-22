import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { stewardStack } from "./src/stack.ts";

export default Alchemy.Stack(
  "RatStackSteward",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    state: Cloudflare.state({
      workerName: "alchemy-state-store-ratstack-state-store",
    }),
  },
  Effect.gen(function* deploySteward() {
    const stage = yield* Stage;
    const { steward, stewardUrl } = yield* stewardStack();

    return {
      stage,
      stewardUrl,
      workerName: steward.workerName,
    };
  })
);
