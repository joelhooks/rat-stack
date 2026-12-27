import { Schema } from "effect";

export class MessageNotFound extends Schema.TaggedError<
  MessageNotFound,
  { readonly brand: unique symbol }
>()("MessageNotFound", {}, { httpApiStatus: 404 }) {}
