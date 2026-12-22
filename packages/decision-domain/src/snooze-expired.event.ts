import * as Domain from "@alchemy.run/domain";

import { Timestamp } from "./values.ts";

export class SnoozeExpired extends Domain.Event("SnoozeExpired", {
  expiredAt: Timestamp,
}) {}
