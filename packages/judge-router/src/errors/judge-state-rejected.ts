import { Schema } from "effect";

export class JudgeStateRejected extends Schema.TaggedError<
  JudgeStateRejected,
  { readonly brand: unique symbol }
>()("JudgeStateRejected", {
  reason: Schema.String,
  routerName: Schema.String,
}) {
  override get message() {
    return `JudgeState fence rejected input for router ${this.routerName}: ${this.reason}`;
  }
}
