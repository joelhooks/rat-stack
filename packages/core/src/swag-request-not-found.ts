import { Schema } from "effect";

export const SWAG_REQUEST_NOT_FOUND =
  "No swag request matches that id and secret. The id or the secret is wrong, and we cannot tell you which. Fix: send the exact `requestId` and `secret` from the receipt to `swagRequest`.";

export class SwagRequestNotFound extends Schema.TaggedError<
  SwagRequestNotFound,
  { readonly brand: unique symbol }
>()("SwagRequestNotFound", {
  message: Schema.Literal(SWAG_REQUEST_NOT_FOUND),
}) {}

export const swagRequestNotFound = () =>
  new SwagRequestNotFound({ message: SWAG_REQUEST_NOT_FOUND });
