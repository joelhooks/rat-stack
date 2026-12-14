import * as Domain from "@alchemy.run/domain";

import { Catalog } from "./Catalog.model.ts";

export class OperatorApi extends Domain.Api(
  "CatalogOperatorApi",
  {
    model: Catalog,
    commands: [
      "RecordSighting",
      "RecordSuggestion",
      "Keep",
      "Drop",
      "RecordFeedback",
      "ResolveFeedback",
      "DismissFeedback",
    ],
    views: ["ItemHistory"],
    streams: [],
    queries: ["Rising", "RepeatAuthors", "Suggestions", "FeedbackInbox"],
  },
  {
    description:
      "Authenticated operator access to private observations, decisions and agent feedback.",
  }
) {}
