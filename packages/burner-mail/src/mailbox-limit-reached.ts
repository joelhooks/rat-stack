import { Schema } from "effect";

export class MailboxLimitReached extends Schema.TaggedError<
  MailboxLimitReached,
  { readonly brand: unique symbol }
>()("MailboxLimitReached", {}, { httpApiStatus: 429 }) {}
