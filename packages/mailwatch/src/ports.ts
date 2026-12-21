import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { SourceUnavailable } from "./source-unavailable.ts";

export const Timestamp = Schema.Natural.annotate({
  description: "Milliseconds since the Unix epoch",
});

export const Token = Schema.NonEmptyString;

export const Duration = Schema.Int.check(Schema.isGreaterThan(0));

export const Identifier = Schema.NonEmptyString.check(Schema.isMaxLength(512));

export const Desk = Schema.NonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/u),
  Schema.isMaxLength(128)
);

export const LiveCursor = Schema.TaggedStruct("Live", {
  after: Token,
  overlapMs: Schema.optionalKey(Schema.Natural),
});

export const ReplayCursor = Schema.TaggedStruct("Replay", {
  since: Timestamp,
  continuation: Schema.NullOr(Token),
});

export const Cursor = Schema.Union([LiveCursor, ReplayCursor]);

export const Message = Schema.Struct({
  messageId: Identifier,
  threadId: Identifier,
  from: Schema.String.annotate({
    description: "Bare lowercase sender address, or empty if unavailable",
  }),
  to: Schema.Array(Identifier),
  date: Timestamp,
  direction: Schema.Literals(["inbound", "outbound"]),
  subject: Schema.String,
  invite: Schema.optionalKey(Schema.Boolean),
  replyKey: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      "Message-ID or References evidence for future cross-source matching",
  }),
});

export const MailboxPage = Schema.Struct({
  messages: Schema.Array(Message),
  nextCursor: Token,
  continuation: Schema.NullOr(Token),
  syncedAt: Schema.NullOr(Timestamp),
});

export const Reply = Schema.Struct({
  threadId: Identifier,
  date: Timestamp,
  direction: Schema.Literals(["inbound", "outbound"]),
});

export { SourceUnavailable } from "./source-unavailable.ts";

export class MailboxSource extends Context.Service<
  MailboxSource,
  {
    readonly listSince: (
      cursor: typeof Cursor.Type
    ) => Effect.Effect<typeof MailboxPage.Type, SourceUnavailable>;
    readonly bodyContains?: (
      messageIds: readonly (typeof Identifier.Type)[],
      terms: readonly [string, ...string[]]
    ) => Effect.Effect<readonly (typeof Identifier.Type)[], SourceUnavailable>;
    readonly repliesIn: (
      threadId: string,
      since: number
    ) => Effect.Effect<readonly (typeof Reply.Type)[], SourceUnavailable>;
  }
>()("@rat-stack/mailwatch/ports/MailboxSource") {}

export { MailboxSources } from "./mailbox-sources.ts";

export const DeliveryRequest = Schema.Struct({
  to: Desk,
  fireId: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  refs: Schema.Array(Identifier),
});

export const DeliveryReceipt = Schema.Struct({ id: Identifier });

export { DeliveryUnconfirmed } from "./delivery-unconfirmed.ts";

export { Delivery } from "./delivery.ts";
