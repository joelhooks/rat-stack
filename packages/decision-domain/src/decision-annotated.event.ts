import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { Note, WriteReceipt } from "./values.ts";

export class DecisionAnnotated extends Domain.Event("DecisionAnnotated", {
  note: Note,
  write: Schema.optional(WriteReceipt),
}) {}
