import * as Domain from "@alchemy.run/domain";

import { Catalog } from "./Catalog.model.ts";

export class OperatorApi extends Domain.Api(
  "CatalogOperatorApi",
  {
    model: Catalog,
    commands: ["RecordSighting", "RecordSuggestion", "Keep", "Drop"],
    views: ["ItemHistory"],
    streams: [],
    queries: ["Rising", "RepeatAuthors", "Suggestions"],
  },
  {
    description:
      "Authenticated operator access to private observations and decisions.",
  }
) {}
