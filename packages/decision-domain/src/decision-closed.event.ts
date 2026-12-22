import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { Closing, WriteReceipt } from "./values.ts";

export class DecisionClosed extends Domain.Event("DecisionClosed", {
  closing: Closing,
  write: Schema.optional(WriteReceipt),
}) {}
