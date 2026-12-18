import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect, Option } from "effect";

import { feedbackBindingAccess } from "./binding-client.js";
import { feedbackFoundation } from "./foundation.js";
import { LearnFeedbackAuth } from "./private-tag.js";

export const feedbackEnabled = Config.Boolean("AUTH_ENABLED").pipe(
  Config.withDefault(false)
);

export const feedbackInfrastructure = Effect.gen(
  function* feedbackInfrastructure() {
    if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
      yield* feedbackFoundation;
    }

    const enabled = yield* feedbackEnabled;

    if (!enabled) {
      return yield* Effect.succeedNone;
    }

    const backend = yield* LearnFeedbackAuth;
    const send = yield* Cloudflare.Workers.Fetch(backend);

    return Option.some(feedbackBindingAccess(send));
  }
);
