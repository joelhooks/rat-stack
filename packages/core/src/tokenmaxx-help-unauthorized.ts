import { Schema } from "effect";

export const OPERATOR_UNAUTHORIZED =
  "Operator calls need the header `Authorization: Bearer <token>` with the help desk operator token.";

export class Unauthorized extends Schema.TaggedError<
  Unauthorized,
  { readonly brand: unique symbol }
>()(
  "Unauthorized",
  { message: Schema.Literal(OPERATOR_UNAUTHORIZED) },
  { httpApiStatus: 401 }
) {}
