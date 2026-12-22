import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { BulletinAcknowledged } from "./bulletin-acknowledged.event.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { NotFound } from "./not-found.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { BulletinId, BulletinRecord } from "./values.ts";

export class AckBulletin extends Domain.Command(
  "AckBulletin",
  {
    target: BulletinId,
    middleware: [RequireDecisionActor],
    input: {},
    events: [BulletinAcknowledged],
    rejects: [Unauthorized, NotFound],
    reply: { bulletin: Schema.NullOr(BulletinRecord) },
  },
  {
    description: "Mark a bulletin as read.",
  }
) {}
