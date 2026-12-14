import { Schema } from "effect";

import { RollbackReceiptSchema } from "./contracts.js";

export class RollbackFailed extends Schema.TaggedError<
  RollbackFailed,
  { readonly brand: unique symbol }
>()("RollbackFailed", {
  receipt: RollbackReceiptSchema,
  recorded: Schema.optionalKey(Schema.Literal(false)).annotateKey({
    description:
      "Present when this receipt is not the one on disk: writing it failed, or qualification stopped before it was recorded.",
  }),
}) {}
