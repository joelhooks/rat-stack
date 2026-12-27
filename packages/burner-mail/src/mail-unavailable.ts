import { Schema } from "effect";

export class MailUnavailable extends Schema.TaggedError<
  MailUnavailable,
  { readonly brand: unique symbol }
>()("MailUnavailable", {}, { httpApiStatus: 503 }) {}
