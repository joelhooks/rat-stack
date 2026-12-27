import { Effect } from "effect";

import BurnerMailWorker from "./burner-mail-worker.ts";

export const burnerMailStack = Effect.fn("burnerMailStack")(
  function* burnerMailStack() {
    const worker = yield* BurnerMailWorker;

    return { workerUrl: worker.url };
  }
);
