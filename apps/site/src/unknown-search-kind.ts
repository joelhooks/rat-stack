import { ContentKind } from "@rat-stack/core/contracts";
import { Schema } from "effect";

const kindList = ContentKind.literals.map((kind) => `\`${kind}\``).join(", ");

export class UnknownSearchKind extends Schema.TaggedError<
  UnknownSearchKind,
  { readonly brand: unique symbol }
>()("UnknownSearchKind", { kind: Schema.String }) {
  override get message() {
    return `Search kind \`${this.kind.replaceAll("`", "")}\` is not a content kind. Search filters by one of ${kindList}. Fix: send \`/search?q=<words>&kind=person\` with one of those kinds.`;
  }
}
