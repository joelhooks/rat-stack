import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { CatalogStore } from "../Catalog/CatalogStore.ts";
import { CatalogUnavailable } from "../Catalog/CatalogUnavailable.rejection.ts";
import { InvalidCatalogCursor } from "../Catalog/InvalidCatalogCursor.rejection.ts";
import { InvalidCatalogInput } from "../Catalog/InvalidCatalogInput.rejection.ts";
import { Operator } from "../Operator.context.ts";
import { OperatorToken, Unauthorized } from "../Operator.middleware.ts";
import { FeedbackIndex } from "./FeedbackIndex.projection.ts";
import {
  FeedbackInboxEntry,
  FeedbackInboxInput,
  feedbackInboxTake,
} from "./FeedbackValues.ts";

export class FeedbackInbox extends Domain.Query(
  "FeedbackInbox",
  {
    input: FeedbackInboxInput.fields,
    success: FeedbackInboxEntry,
    paged: true,
    waitsFor: [FeedbackIndex],
    middleware: [OperatorToken],
    rejects: [
      Unauthorized,
      CatalogUnavailable,
      InvalidCatalogCursor,
      InvalidCatalogInput,
    ],
  },
  {
    description:
      "List agent feedback with one status, open by default, most recently reported first, at most 50 per page. Each entry has the latest report's detail, the report count, the first and last report times and the status. Close it with ResolveFeedback or DismissFeedback; a later report reopens it.",
  }
) {}

export const FeedbackInboxLive = FeedbackInbox.toLayer(
  Effect.gen(function* feedbackInboxHandler() {
    const store = yield* CatalogStore;

    return Effect.fn("FeedbackInbox.handle")(function* handle(input, page) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return yield* store.feedbackInbox(input, page);
    });
  }),
  { take: feedbackInboxTake }
);
