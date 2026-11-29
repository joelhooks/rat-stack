import * as Domain from "@alchemy.run/domain";

import { rejects } from "./batch-contract.ts";
import { OperatorToken } from "./Operator.middleware.ts";
import { WikiRevisionPublished } from "./WikiRevisionPublished.event.ts";
import { Revision, WikiId } from "./WikiValues.ts";

export class RollbackToRevision extends Domain.Command(
  "RollbackToRevision",
  {
    target: WikiId,
    middleware: [OperatorToken],
    input: { expectedHeadRevision: Revision, revision: Revision },
    events: [WikiRevisionPublished],
    rejects,
  },
  {
    description:
      "Restore a prior checked state as a new revision without rewriting history.",
  }
) {}
