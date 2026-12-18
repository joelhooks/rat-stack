import { ContentKind } from "@rat-stack/core/contracts";
import { Schema } from "effect";

export class SeveralSearchKinds extends Schema.TaggedError<
  SeveralSearchKinds,
  { readonly brand: unique symbol }
>()("SeveralSearchKinds", {
  kinds: Schema.NonEmptyArray(ContentKind),
}) {
  override get message() {
    return this.guidance(true);
  }

  guidance(hosted: boolean) {
    return `Search takes one kind, not ${this.kinds.length}. The search capability filters by a single kind${hosted ? ", like `POST /api/search`" : ""}. Fix: send one request per kind, such as \`/search?q=<words>&kind=${this.kinds[0]}\`.`;
  }
}
