import { Schema } from "effect";

import { DecisionId } from "../schema.js";

export class DecisionStoreUnavailable extends Schema.TaggedError<
  DecisionStoreUnavailable,
  { readonly brand: unique symbol }
>()("DecisionStoreUnavailable", { decisionId: DecisionId }) {
  override get message() {
    return `The owner's record for ${this.decisionId} could not be read`;
  }
}
