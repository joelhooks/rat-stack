import { Effect, Schema } from "effect";

import { unseenInbound } from "./mailwatch-model.ts";
import type { Watch } from "./mailwatch-model.ts";
import { SourceUnavailable } from "./ports.ts";
import type { MailboxSource, Message } from "./ports.ts";

export class BodySearchUnsupported extends Schema.TaggedError<
  BodySearchUnsupported,
  { readonly brand: unique symbol }
>()("BodySearchUnsupported", {}) {
  override get message() {
    return `${this._tag}: Mailbox source cannot match body terms. Choose a source with bodyContains support or remove bodyTerms.`;
  }
}

const redactBodyFailure = () =>
  new SourceUnavailable({ operation: "bodyContains" });

export const bodyLookupFor = Effect.fnUntraced(function* bodyLookupFor(
  watch: typeof Watch.Type,
  source: MailboxSource["Service"]
) {
  const terms = watch.bodyTerms;

  if (terms === undefined) {
    return null;
  }

  const lookup = source.bodyContains;

  if (lookup === undefined) {
    return yield* new BodySearchUnsupported();
  }

  return Effect.fnUntraced(function* bodyMatches(
    messages: readonly (typeof Message.Type)[],
    seen: ReadonlySet<string>
  ) {
    const ids = [
      ...new Set(
        unseenInbound(watch, messages, seen).map(({ messageId }) => messageId)
      ),
    ];

    if (ids.length === 0) {
      return [];
    }

    return yield* lookup(ids, terms).pipe(Effect.mapError(redactBodyFailure));
  });
});
