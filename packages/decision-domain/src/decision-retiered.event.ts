import * as Domain from "@alchemy.run/domain";

import { Bucket, Timestamp } from "./values.ts";

export class DecisionRetiered extends Domain.Event("DecisionRetiered", {
  bucket: Bucket,
  retieredAt: Timestamp,
}) {}
