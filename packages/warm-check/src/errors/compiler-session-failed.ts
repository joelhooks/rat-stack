import { Schema } from "effect";

export class CompilerSessionFailed extends Schema.TaggedError<
  CompilerSessionFailed,
  { readonly brand: unique symbol }
>()("CompilerSessionFailed", {
  cause: Schema.Defect(),
  operation: Schema.String,
}) {
  override get message() {
    return `The compiler session failed during ${this.operation}`;
  }
}
