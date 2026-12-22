import { Schema } from "effect";

export class SignInNeeded extends Schema.TaggedError<
  SignInNeeded,
  { readonly brand: unique symbol }
>()("SignInNeeded", {}) {}
