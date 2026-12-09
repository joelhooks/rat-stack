import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { IntakeToken } from "../Intake.middleware.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId, SecretDigest } from "./SwagValues.ts";

export class WallHidden extends Domain.Event("WallHidden", {
  requestId: RequestId,
}) {}

export class HideFromWall extends Domain.Command(
  "HideFromWall",
  {
    target: ShelfId,
    middleware: [IntakeToken],
    input: { requestId: RequestId, secretDigest: SecretDigest },
    events: [WallHidden],
    rejects: [RequestNotFound],
    reply: { changed: Schema.Boolean },
  },
  {
    description:
      "Keep a request off the wall for good, checked against the digest of its receipt secret. A wrong id and a wrong secret get the same RequestNotFound.",
  }
) {}
