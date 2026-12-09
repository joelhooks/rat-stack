import { Schema } from "effect";

export const SWAG_PROOF_MESSAGES = {
  "too-big":
    "Evidence is over 40 lines or 2 KB. We take the sin or the test, not the codebase. Fix: trim `snippet`, `function` or `test` to the lines that matter.",
  "looks-like-a-secret":
    "A field looks like it holds a credential. We never store secrets, even forgotten ones. Fix: replace the value with `<redacted>` and send again.",
  "mutant-claimed":
    "That mutant is already claimed on an open or shipped request. Each mutant earns one item. Fix: kill another mutant from `mutants.out/missed.txt`, then fetch a fresh ticket.",
} as const;

export type SwagProofReason = keyof typeof SWAG_PROOF_MESSAGES;

const proofReasons = [
  "too-big",
  "looks-like-a-secret",
  "mutant-claimed",
] as const satisfies readonly SwagProofReason[];

const proofMessages = [
  SWAG_PROOF_MESSAGES["too-big"],
  SWAG_PROOF_MESSAGES["looks-like-a-secret"],
  SWAG_PROOF_MESSAGES["mutant-claimed"],
] as const;

export class SwagProofRefused extends Schema.TaggedError<
  SwagProofRefused,
  { readonly brand: unique symbol }
>()("SwagProofRefused", {
  reason: Schema.Literals(proofReasons),
  message: Schema.Literals(proofMessages),
}) {}

export const swagProofRefused = (reason: SwagProofReason) =>
  new SwagProofRefused({ reason, message: SWAG_PROOF_MESSAGES[reason] });
