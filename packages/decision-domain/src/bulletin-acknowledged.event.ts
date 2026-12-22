import * as Domain from "@alchemy.run/domain";

import { Timestamp } from "./values.ts";

export class BulletinAcknowledged extends Domain.Event("BulletinAcknowledged", {
  acknowledgedAt: Timestamp,
}) {}
