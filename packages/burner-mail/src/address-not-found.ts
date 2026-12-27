import { Schema } from "effect";

export class AddressNotFound extends Schema.TaggedError<
  AddressNotFound,
  { readonly brand: unique symbol }
>()("AddressNotFound", {}, { httpApiStatus: 404 }) {}
