import * as Domain from "@alchemy.run/domain";

import { WikiModel } from "./Wiki.model.ts";

export class WikiOperatorApi extends Domain.Api(
  "WikiOperatorApi",
  {
    model: WikiModel,
    commands: ["ValidateBatch", "CommitBatch", "RollbackToRevision"],
    views: ["WikiHistory"],
    streams: [],
    queries: [],
  },
  {
    description:
      "Authenticated wiki validation, publishing, rollback and history.",
  }
) {}
