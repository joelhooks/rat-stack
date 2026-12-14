import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  DismissFeedback,
  FeedbackDismissed,
} from "./DismissFeedback.command.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { FeedbackReported, RecordFeedback } from "./RecordFeedback.command.ts";
import {
  FeedbackResolved,
  ResolveFeedback,
} from "./ResolveFeedback.command.ts";
import { UnreportedFeedback } from "./UnreportedFeedback.rejection.ts";

const reportKeyOf = (observedAt: DateTime.Utc) =>
  String(DateTime.toEpochMillis(observedAt));

const FeedbackState = Schema.Struct({
  status: Schema.Literals(["unreported", "open", "resolved", "dismissed"]),
  reportKeys: Schema.Array(Schema.String),
});

export class Feedback extends Domain.Aggregate(
  "Feedback",
  {
    id: FeedbackId,
    state: FeedbackState,
    initial: { status: "unreported", reportKeys: [] },
    commands: [RecordFeedback, ResolveFeedback, DismissFeedback],
    decide: {
      RecordFeedback: (state, command) =>
        state.reportKeys.includes(reportKeyOf(command.observedAt))
          ? []
          : [
              new FeedbackReported({
                feedback: command.feedback,
                observedAt: command.observedAt,
              }),
            ],
      ResolveFeedback: (state, command) => {
        if (state.status === "unreported") {
          return new UnreportedFeedback();
        }

        return state.status === "resolved"
          ? []
          : [new FeedbackResolved({ why: command.why })];
      },
      DismissFeedback: (state, command) => {
        if (state.status === "unreported") {
          return new UnreportedFeedback();
        }

        return state.status === "dismissed"
          ? []
          : [new FeedbackDismissed({ why: command.why })];
      },
    },
    evolve: {
      FeedbackReported: (state, event): typeof FeedbackState.Type => ({
        status: "open",
        reportKeys: [...state.reportKeys, reportKeyOf(event.observedAt)],
      }),
      FeedbackResolved: (state): typeof FeedbackState.Type => ({
        ...state,
        status: "resolved",
      }),
      FeedbackDismissed: (state): typeof FeedbackState.Type => ({
        ...state,
        status: "dismissed",
      }),
    },
    reply: {
      RecordFeedback: (state, events) => ({
        outcome:
          events.length > 0 && state.reportKeys.length === 1 ? "new" : "merged",
      }),
    },
  },
  {
    description:
      "One piece of agent feedback, its repeated reports and the operator's resolution. A new report reopens resolved or dismissed feedback.",
  }
) {}
