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

const ArrivalToken = Schema.fromJsonString(
  Schema.Struct({ arrival: Schema.Natural })
);

const decodeArrival = Schema.decodeEffect(ArrivalToken);

const decodeWatermark = Schema.decodeEffect(Schema.FiniteFromString);

export const fakeMailbox = (
  snapshot: Effect.Effect<MailboxSnapshot, SourceUnavailable>,
  pageSize: number,
  order: "arrival" | "timestamp" = "timestamp"
) =>
  MailboxSource.of({
    listSince: Effect.fn("FakeMailbox.listSince")(function* listSince(
      cursor: typeof Cursor.Type
    ) {
      const { messages, syncedAt } = yield* snapshot;

      if (Predicate.isTagged(cursor, "Live")) {
        const watermark = yield* (
          order === "arrival"
            ? decodeArrival(cursor.after).pipe(
                Effect.map(({ arrival }) => arrival)
              )
            : decodeWatermark(cursor.after)
        ).pipe(
          Effect.catch(
            (error) =>
              new SourceUnavailable({ operation: "listSince", cause: error })
          )
        );

        return {
          messages:
            order === "arrival"
              ? messages.slice(watermark)
              : messages.filter(
                  ({ date }) => date >= watermark - (cursor.overlapMs ?? 0)
                ),
          nextCursor:
            order === "arrival"
              ? JSON.stringify({ arrival: messages.length })
              : String(Math.max(watermark, syncedAt ?? 0)),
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
        nextCursor:
          order === "arrival"
            ? JSON.stringify({ arrival: end })
            : String(watermark),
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
