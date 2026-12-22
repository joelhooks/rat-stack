import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { Progress, Timestamp, WriteReceipt } from "./values.ts";

export class ProgressReported extends Domain.Event("ProgressReported", {
  progress: Progress,
  reportedAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
