import * as Domain from "@alchemy.run/domain";

import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class RequestExpired extends Domain.Event("RequestExpired", {
  requestId: RequestId,
}) {}

export class ExpireRequest extends Domain.Command(
  "ExpireRequest",
  {
    target: ShelfId,
    input: { requestId: RequestId },
    events: [RequestExpired],
  },
  {
    description:
      "Expire a request still pending at its deadline. Scheduled when it arrives; does nothing once it has moved on.",
  }
) {}
