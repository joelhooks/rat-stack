import { Context } from "effect";
import type { Effect } from "effect";

import type { ProofOutcome, ProofRun } from "./schema.js";

export class ProofChecker extends Context.Service<
  ProofChecker,
  {
    readonly prove: (run: ProofRun) => Effect.Effect<ProofOutcome>;
  }
>()("@rat-stack/spec/proof-checker/ProofChecker") {}
