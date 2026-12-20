import { Schema } from "effect";

export class InvalidReplayMode extends Schema.TaggedError<
  InvalidReplayMode,
  { readonly brand: unique symbol }
>()("InvalidReplayMode", { cause: Schema.Redacted(Schema.Unknown) }) {
  override readonly message =
    "Invalid replay mode. Use apply to change loops or shadow to record decisions only.";
}
