import { Schema } from "effect";

import { DecisionRecord } from "../schema.js";

export class DecisionConflict extends Schema.TaggedError<
  DecisionConflict,
  { readonly brand: unique symbol }
>()("DecisionConflict", { record: DecisionRecord }) {
  override get message() {
    return `The owner already holds a different outcome at revision ${this.record.revision}`;
  }
}
