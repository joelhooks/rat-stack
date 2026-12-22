import { Schema } from "effect";

export class AlreadyServed extends Schema.TaggedError<
  AlreadyServed,
  { readonly brand: unique symbol }
>()("AlreadyServed", { pid: Schema.Int }) {
  override get message() {
    return `Process ${this.pid} already serves this checkout`;
  }
}
