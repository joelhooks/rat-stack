import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { CardBody, Timestamp, WriteReceipt } from "./values.ts";

export class DecisionOpened extends Domain.Event("DecisionOpened", {
  body: CardBody,
  openedAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
