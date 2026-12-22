import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { BulletinRecord, CardRecord } from "./values.ts";

export class SubmissionConflict extends Domain.Rejection(
  "SubmissionConflict",
  {
    record: Schema.NullOr(CardRecord),
    bulletin: Schema.optional(BulletinRecord),
  },
  {
    httpApiStatus: 409,
    description:
      "This write disagrees with what is already recorded: a key was reused with different content, the id is taken, or the answer it refers to was undone.",
  }
) {}
