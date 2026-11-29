import * as Domain from "@alchemy.run/domain";

import { batch, rejects } from "./batch-contract.ts";
import { OperatorToken } from "./Operator.middleware.ts";
import { WikiRevisionPublished } from "./WikiRevisionPublished.event.ts";
import { WikiId } from "./WikiValues.ts";

export class CommitBatch extends Domain.Command(
  "CommitBatch",
  {
    target: WikiId,
    middleware: [OperatorToken],
    input: batch,
    events: [WikiRevisionPublished],
    rejects,
  },
  { description: "Publish one checked batch at its expected head revision." }
) {}
