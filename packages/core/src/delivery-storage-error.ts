import { Schema } from "effect";

export class DeliveryStorageError extends Schema.TaggedError<
  DeliveryStorageError,
  { readonly brand: unique symbol }
>()("DeliveryStorageError", {
  operation: Schema.Literals(["read", "write", "transaction"]),
  cause: Schema.Defect(),
}) {}
