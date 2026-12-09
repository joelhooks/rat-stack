import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { Sku } from "./SwagValues.ts";

export class OutOfStock extends Domain.Rejection(
  "OutOfStock",
  { sku: Sku, reason: Schema.Literals(["none_free", "queue_full"]) },
  {
    httpApiStatus: 409,
    description:
      "No unit of that size is free, or enough people already wait for the free units.",
  }
) {}
