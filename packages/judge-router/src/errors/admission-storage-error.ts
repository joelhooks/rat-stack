import { Schema } from "effect";

export class AdmissionStorageError extends Schema.TaggedError<
  AdmissionStorageError,
  { readonly brand: unique symbol }
>()("AdmissionStorageError", {
  identity: Schema.String,
  operation: Schema.Literals([
    "claim",
    "complete",
    "fail",
    "open",
    "passStats",
    "read",
    "writeReceipt",
  ]),
  reason: Schema.String,
}) {
  override get message() {
    return `Admission storage failed during ${this.operation} for ${this.identity}: ${this.reason}`;
  }
}
