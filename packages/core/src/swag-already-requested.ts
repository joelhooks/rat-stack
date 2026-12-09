import { Schema } from "effect";

export const SWAG_ALREADY_REQUESTED =
  "This person already has an open swag request. A person can hold one pending or approved request at a time. Fix: check it with `swagRequest`, or withdraw it there before asking again.";

export class SwagAlreadyRequested extends Schema.TaggedError<
  SwagAlreadyRequested,
  { readonly brand: unique symbol }
>()("SwagAlreadyRequested", {
  message: Schema.Literal(SWAG_ALREADY_REQUESTED),
}) {}

export const swagAlreadyRequested = () =>
  new SwagAlreadyRequested({ message: SWAG_ALREADY_REQUESTED });
