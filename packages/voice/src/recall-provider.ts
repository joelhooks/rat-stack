import { Context } from "effect";
import type { Effect } from "effect";

import type { MemoryUnavailable } from "./errors.js";

export class RecallProvider extends Context.Service<
  RecallProvider,
  {
    readonly lookup: (
      text: string
    ) => Effect.Effect<readonly string[], MemoryUnavailable>;
  }
>()("@rat-stack/voice/recall-provider/RecallProvider") {}
