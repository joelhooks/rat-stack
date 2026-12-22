import { Schema } from "effect";

export class StaleSnapshot extends Schema.TaggedError<
  StaleSnapshot,
  { readonly brand: unique symbol }
>()("StaleSnapshot", { files: Schema.Array(Schema.String) }) {
  override get message() {
    return `The compiler snapshot does not match disk for ${this.files.join(", ")}`;
  }
}
