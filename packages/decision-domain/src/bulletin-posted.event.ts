import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { BulletinContent, Timestamp, WriteReceipt } from "./values.ts";

export class BulletinPosted extends Domain.Event("BulletinPosted", {
  content: BulletinContent,
  postedAt: Timestamp,
  write: Schema.optional(WriteReceipt),
}) {}
