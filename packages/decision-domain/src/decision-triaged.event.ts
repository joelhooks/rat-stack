import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { Bucket, CardBody, Timestamp, WriteReceipt } from "./values.ts";

export class DecisionTriaged extends Domain.Event("DecisionTriaged", {
  body: CardBody,
  heldBucket: Schema.optional(Bucket).annotate({
    description:
      "The bucket Switchboard asked for and did not get, because a person placed the card",
  }),
  answersDeskWait: Schema.optional(Schema.Boolean),
  triagedAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
