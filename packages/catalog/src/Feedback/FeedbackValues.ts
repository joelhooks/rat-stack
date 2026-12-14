import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import { InvalidCatalogInput } from "../Catalog/InvalidCatalogInput.rejection.ts";
import { FeedbackDismissed } from "./DismissFeedback.command.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { FeedbackDetail } from "./FeedbackDetail.ts";
import { FeedbackReported } from "./RecordFeedback.command.ts";
import { FeedbackResolved } from "./ResolveFeedback.command.ts";

export const FeedbackStatus = Schema.Literals([
  "open",
  "resolved",
  "dismissed",
]);

export const feedbackInboxTake = { default: 20, max: 50 };

export const FeedbackEventRow = Schema.Struct({
  feedback: FeedbackId,
  stream: Schema.NonEmptyString,
  seq: Schema.Int.check(Schema.isGreaterThan(0)),
  recordedAt: Schema.DateTimeUtcFromString,
  event: Schema.Union([FeedbackReported, FeedbackResolved, FeedbackDismissed]),
});

export const FeedbackInboxInput = Schema.Struct({
  status: Schema.optionalKey(FeedbackStatus),
});

export const FeedbackInboxEntry = Schema.Struct({
  id: FeedbackId,
  detail: FeedbackDetail,
  reports: Schema.Int.check(Schema.isGreaterThan(0)),
  firstReportedAt: Schema.DateTimeUtcFromString,
  lastReportedAt: Schema.DateTimeUtcFromString,
  status: FeedbackStatus,
});

export const feedbackStatusOf = (event: typeof FeedbackEventRow.Type.event) =>
  Match.value(event).pipe(
    Match.tags({
      FeedbackReported: (): "open" => "open",
      FeedbackResolved: (): "resolved" => "resolved",
      FeedbackDismissed: (): "dismissed" => "dismissed",
    }),
    Match.exhaustive
  );

const decodeFeedbackInboxInput = Schema.decodeEffect(
  Schema.toType(FeedbackInboxInput)
);

export const validateFeedbackInboxInput = (
  input: typeof FeedbackInboxInput.Type
) =>
  decodeFeedbackInboxInput(input).pipe(
    Effect.mapError(
      (cause) => new InvalidCatalogInput({ operation: "feedbackInbox", cause })
    )
  );

const decodeFeedbackRows = Schema.decodeEffect(
  Schema.Array(Schema.toType(FeedbackEventRow))
);

export const validateFeedbackRows = (
  rows: readonly (typeof FeedbackEventRow.Type)[]
) =>
  decodeFeedbackRows(rows).pipe(
    Effect.mapError(
      (cause) => new InvalidCatalogInput({ operation: "record", cause })
    )
  );
