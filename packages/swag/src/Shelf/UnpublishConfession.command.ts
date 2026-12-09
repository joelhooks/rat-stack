import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { WallWriter } from "../Wall.middleware.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class ConfessionUnpublished extends Domain.Event(
  "ConfessionUnpublished",
  { requestId: RequestId }
) {}

export class UnpublishConfession extends Domain.Command(
  "UnpublishConfession",
  {
    target: ShelfId,
    middleware: [OperatorToken, WallWriter],
    input: { requestId: RequestId },
    events: [ConfessionUnpublished],
    rejects: [],
  },
  {
    description:
      "Take a wall entry down. Its row is deleted in the same call; a request that was never published changes nothing.",
  }
) {}
