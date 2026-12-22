import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { CardBody, Timestamp, WriteReceipt } from "./values.ts";

export class DecisionProposed extends Domain.Event("DecisionProposed", {
  body: CardBody,
  proposedAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
