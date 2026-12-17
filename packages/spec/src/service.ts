import { Context } from "effect";
import type { Effect } from "effect";

import type { SpecOutcome, SpecRun } from "./schema.js";

export class SpecChecker extends Context.Service<
  SpecChecker,
  {
    readonly check: (run: SpecRun) => Effect.Effect<SpecOutcome>;
  }
>()("@rat-stack/spec/service/SpecChecker") {}
