import { Schema } from "effect";

export const MASKED_INTEREST_REPLAY =
  "Cannot replay a redacted interest card. Submit a new human-approved card with a fresh ticket.";

export class MaskedInterestReplay extends Schema.TaggedError<
  MaskedInterestReplay,
  { readonly brand: unique symbol }
>()("MaskedInterestReplay", {
  message: Schema.Literal(MASKED_INTEREST_REPLAY),
}) {}

export const maskedInterestReplay = () =>
  new MaskedInterestReplay({ message: MASKED_INTEREST_REPLAY });
