import { Console, Effect, Option } from "effect";

import type { ProofOutcome, SpecOutcome } from "./schema.js";

export const onlyInvariant = (cfg: string, invariant: string) => {
  const block = /^INVARIANTS?\n(?: {2}\w+\n)+/mu;

  return block.test(cfg)
    ? Option.some(cfg.replace(block, `INVARIANT\n  ${invariant}\n`))
    : Option.none();
};

export const warnNotChecked = (
  cfg: string,
  outcome: SpecOutcome | ProofOutcome
) =>
  outcome.kind === "notChecked"
    ? Console.log(`::warning::not checked: ${cfg}: ${outcome.reason}`)
    : Effect.void;
