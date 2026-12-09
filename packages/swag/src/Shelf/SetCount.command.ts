import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShelfId } from "./Shelf.id.ts";
import { Sku } from "./SwagValues.ts";

export const SWAG_COUNT_MAX = 10_000;

export class CountSet extends Domain.Event("CountSet", {
  sku: Sku,
  count: Schema.Int,
}) {}

export class CountBelowCommitted extends Domain.Rejection(
  "CountBelowCommitted",
  {
    sku: Sku,
    requested: Schema.Int,
    committed: Schema.Int,
    approved: Schema.Int,
    shipped: Schema.Int,
  },
  {
    httpApiStatus: 409,
    description:
      "The count is below the units already approved and shipped. Set at least the committed number.",
  }
) {}

export class SetCount extends Domain.Command(
  "SetCount",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: {
      sku: Sku,
      count: Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: SWAG_COUNT_MAX })
      ),
    },
    events: [CountSet],
    rejects: [CountBelowCommitted],
  },
  {
    description:
      "Set how many units of one size exist in total, including those approved and shipped.",
  }
) {}
