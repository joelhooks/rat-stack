import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { NoteAuthor, Timestamp, WriteReceipt } from "./values.ts";

export class DecisionWoken extends Domain.Event("DecisionWoken", {
  wokenBy: NoteAuthor,
  wokenAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
