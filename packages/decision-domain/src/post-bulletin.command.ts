import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { BulletinPosted } from "./bulletin-posted.event.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  BulletinContent,
  BulletinId,
  BulletinRecord,
  WriteKey,
} from "./values.ts";

export class PostBulletin extends Domain.Command(
  "PostBulletin",
  {
    target: BulletinId,
    middleware: [RequireDecisionActor],
    input: {
      ...BulletinContent.fields,
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [BulletinPosted],
    rejects: [Unauthorized, SubmissionConflict],
    reply: { bulletin: Schema.NullOr(BulletinRecord) },
  },
  {
    description:
      "Tell the person something that needs no answer. A bulletin never counts towards the urgent badge.",
  }
) {}
