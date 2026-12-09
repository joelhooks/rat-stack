import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { WallWriter } from "../Wall.middleware.ts";
import { NotPublishable } from "./NotPublishable.rejection.ts";
import { EntryDigest, Month, WallEntry } from "./Qualification.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class ConfessionPublished extends Domain.Event("ConfessionPublished", {
  requestId: RequestId,
  entryDigest: EntryDigest,
  month: Month,
}) {}

export class PublishConfession extends Domain.Command(
  "PublishConfession",
  {
    target: ShelfId,
    middleware: [OperatorToken, WallWriter],
    input: { requestId: RequestId, entry: WallEntry, entryDigest: EntryDigest },
    events: [ConfessionPublished],
    rejects: [NotPublishable],
  },
  {
    description:
      "Put a person-written entry for one approved sin on the wall. The event keeps only the request id and the entry's SHA-256; the text goes to the wall store after the commit, and the wall serves it only while its digest matches.",
  }
) {}
