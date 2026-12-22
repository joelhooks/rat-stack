import { Context } from "effect";
import type { Effect, Option, Stream } from "effect";

import type { DecisionStoreUnavailable } from "./failures/index.js";
import type { DecisionRecord } from "./schema.js";

export class DecisionStore extends Context.Service<
  DecisionStore,
  {
    readonly read: (
      decisionId: string
    ) => Effect.Effect<
      Option.Option<typeof DecisionRecord.Type>,
      DecisionStoreUnavailable
    >;
    readonly changes: (
      decisionId: string
    ) => Stream.Stream<typeof DecisionRecord.Type>;
  }
>()("@rat-stack/decision/decision-store/DecisionStore") {}
