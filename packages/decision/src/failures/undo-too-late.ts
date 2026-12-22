import { Schema } from "effect";

import { Revision } from "../schema.js";

export class UndoTooLate extends Schema.TaggedError<
  UndoTooLate,
  { readonly brand: unique symbol }
>()("UndoTooLate", { revision: Revision }) {
  override get message() {
    return `The undo window for revision ${this.revision} has closed`;
  }
}
