import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { IntakeToken } from "../Intake.middleware.ts";
import { ContactForgotten } from "./ContactForgotten.event.ts";
import { RequestExpired } from "./ExpireRequest.command.ts";
import { WallHidden } from "./HideFromWall.command.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId, SecretDigest, Sku } from "./SwagValues.ts";

export class RequestWithdrawn extends Domain.Event("RequestWithdrawn", {
  requestId: RequestId,
}) {}

export class RequestCancelled extends Domain.Event("RequestCancelled", {
  requestId: RequestId,
  sku: Sku,
}) {}

export class WithdrawRequest extends Domain.Command(
  "WithdrawRequest",
  {
    target: ShelfId,
    middleware: [IntakeToken],
    input: { requestId: RequestId, secretDigest: SecretDigest },
    events: [
      RequestWithdrawn,
      RequestCancelled,
      RequestExpired,
      ContactForgotten,
      WallHidden,
    ],
    rejects: [RequestNotFound],
    reply: { changed: Schema.Boolean },
  },
  {
    description:
      "Withdraw a request and delete its address, checked against the digest of its receipt secret. A pending request is withdrawn, an approved one cancelled, one pending past its deadline expired, and a shipped one keeps its status and leaves the wall for good.",
  }
) {}
