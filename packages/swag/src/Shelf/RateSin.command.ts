import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { Severity, SinCategory } from "./Qualification.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class SinRated extends Domain.Event("SinRated", {
  requestId: RequestId,
  severity: Severity,
  category: SinCategory,
}) {}

export class RateSin extends Domain.Command(
  "RateSin",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: {
      requestId: RequestId,
      severity: Severity,
      category: SinCategory,
    },
    events: [SinRated],
    rejects: [RequestNotFound],
  },
  {
    description:
      "A person sets a sin's severity and, if the agent filed it under the wrong category, the right one. Only pending, approved or shipped sins can be rated.",
  }
) {}
