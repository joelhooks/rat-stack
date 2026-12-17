import { Schema } from "effect";

export class StubDisposeFailed extends Schema.TaggedError<
  StubDisposeFailed,
  { readonly brand: unique symbol }
>()("StubDisposeFailed", {
  cause: Schema.Defect(),
}) {}
