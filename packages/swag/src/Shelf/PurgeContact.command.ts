import * as Domain from "@alchemy.run/domain";

import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class ContactPurged extends Domain.Event("ContactPurged", {
  requestId: RequestId,
}) {}

export class PurgeContact extends Domain.Command(
  "PurgeContact",
  {
    target: ShelfId,
    input: { requestId: RequestId },
    events: [ContactPurged],
  },
  {
    description:
      "Mark a shipped request's address due for deletion once its retention ends. Scheduled when it ships.",
  }
) {}
