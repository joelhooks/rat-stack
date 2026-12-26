/* oxlint-disable eslint/max-classes-per-file -- The two ways the shared file fails. */
import { Schema } from "effect";

export class StoreBusy extends Schema.TaggedError<
  StoreBusy,
  { readonly brand: unique symbol }
>()("StoreBusy", { waitedMs: Schema.Natural }) {
  override get message() {
    return `Another process held the shared file for more than ${this.waitedMs} ms, so nothing was written. It is safe to try again.`;
  }
}

export class StoreBroken extends Schema.TaggedError<
  StoreBroken,
  { readonly brand: unique symbol }
>()("StoreBroken", { cause: Schema.Defect() }) {
  override readonly message =
    "The shared file can't be read or written. Nothing was changed. Fix: check the host's file path and permissions.";
}
