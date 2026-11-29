import * as Domain from "@alchemy.run/domain";

import { batch, rejects } from "./batch-contract.ts";
import { OperatorToken } from "./Operator.middleware.ts";
import { Revision, WikiId } from "./WikiValues.ts";

export class ValidateBatch extends Domain.Command(
  "ValidateBatch",
  {
    target: WikiId,
    middleware: [OperatorToken],
    input: batch,
    events: [],
    rejects,
    reply: { headRevision: Revision },
  },
  { description: "Check a complete candidate without publishing a revision." }
) {}
