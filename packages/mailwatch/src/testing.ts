import { Effect, Layer, Predicate, Schema } from "effect";

import {
  Delivery,
  MailboxSource,
  MailboxSources,
  SourceUnavailable,
} from "./ports.ts";
import type {
  Cursor,
  DeliveryReceipt,
  DeliveryRequest,
  DeliveryUnconfirmed,
  Message,
} from "./ports.ts";

interface MailboxSnapshot {
  readonly messages: readonly (typeof Message.Type)[];
  readonly syncedAt: number | null;
}

const ReplayToken = Schema.fromJsonString(
  Schema.Struct({
    offset: Schema.Natural,
    end: Schema.Natural,
    watermark: Schema.Natural,
  })
);

export const fakeMailbox = (
  snapshot: Effect.Effect<MailboxSnapshot, SourceUnavailable>,
  pageSize: number
) =>
  MailboxSource.of({
    listSince: Effect.fn("FakeMailbox.listSince")(function* listSince(
      cursor: typeof Cursor.Type
    ) {
      const { messages, syncedAt } = yield* snapshot;

      if (Predicate.isTagged(cursor, "Live")) {
        const watermark = yield* Schema.decodeEffect(Schema.FiniteFromString)(
          cursor.after
        ).pipe(
          Effect.catch(
            (error) =>
              new SourceUnavailable({ operation: "listSince", cause: error })
          )
        );

        return {
          messages: messages.filter(
            ({ date }) => date >= watermark - cursor.overlapMs
          ),
          nextCursor: String(Math.max(watermark, syncedAt ?? 0)),
          continuation: null,
          syncedAt,
        };
      }

      const snapshotCursor =
        cursor.continuation === null
          ? { offset: 0, end: messages.length, watermark: syncedAt ?? 0 }
          : yield* Schema.decodeEffect(ReplayToken)(cursor.continuation).pipe(
              Effect.catch(
                (error) =>
                  new SourceUnavailable({
                    operation: "listSince",
                    cause: error,
                  })
              )
            );

      const { offset, end, watermark } = snapshotCursor;
      const next = Math.min(offset + pageSize, end);

      return {
        messages: messages
          .slice(offset, next)
          .filter(({ date }) => date >= cursor.since),
        nextCursor: String(watermark),
        continuation:
          next < end ? JSON.stringify({ offset: next, end, watermark }) : null,
        syncedAt,
      };
    }),
    repliesIn: Effect.fn("FakeMailbox.repliesIn")(
      function* repliesIn(threadId, since) {
        const { messages } = yield* snapshot;

        return messages.filter(
          ({ date, threadId: thread, direction }) =>
            date > since && thread === threadId && direction === "outbound"
        );
      }
    ),
  });

export const fakeMailboxes = (
  accounts: ReadonlyMap<string, MailboxSource["Service"]>
) =>
  Layer.succeed(MailboxSources, {
    forAccount: Effect.fn("FakeMailbox.forAccount")(function* forAccount(
      account: string
    ) {
      const source = accounts.get(account);

      if (source === undefined) {
        return yield* new SourceUnavailable({ operation: "listSince" });
      }

      return source;
    }),
  });

export const fakeDelivery = (
  send: (
    request: typeof DeliveryRequest.Type
  ) => Effect.Effect<typeof DeliveryReceipt.Type, DeliveryUnconfirmed>
) => Layer.succeed(Delivery, { send });
