import { Schema } from "effect";

export class NoDecisionToRefine extends Schema.TaggedError<
  NoDecisionToRefine,
  { readonly brand: unique symbol }
>()("NoDecisionToRefine", {}) {
  override readonly message =
    "No decision exists for this event and mode. Process it before asking to refine an escalation.";
}
