import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Intake } from "../Intake.context.ts";
import { IntakeToken } from "../Intake.middleware.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { SHELF } from "./Shelf.id.ts";
import type { ShelfState } from "./ShelfState.ts";
import { availableOf } from "./ShelfState.ts";
import { Country, Sku, SWAG_SKUS } from "./SwagValues.ts";

export const StockReport = Schema.Struct({
  stock: Schema.Array(Schema.Struct({ sku: Sku, available: Schema.Int })),
  shipTo: Schema.Array(Country),
});

export const stockOf = (state: typeof ShelfState.Type) => ({
  stock: SWAG_SKUS.map((sku) => ({
    sku,
    available: Math.max(0, availableOf(state, sku)),
  })),
  shipTo: state.shipTo,
});

export class SwagStock extends Domain.Query(
  "SwagStock",
  {
    input: {},
    success: StockReport,
    middleware: [IntakeToken],
    rejects: [Unauthorized],
  },
  {
    description:
      "Units free per size and the countries we ship to, read from the Shelf's latest state.",
  }
) {}

export const SwagStockLive = SwagStock.toLayer(
  Effect.gen(function* swagStockHandler() {
    const shelves = yield* Shelf;

    return Effect.fn("SwagStock.handle")(function* handle() {
      if (Option.isNone(yield* Effect.serviceOption(Intake))) {
        return yield* new Unauthorized();
      }

      return stockOf(yield* shelves.get(SHELF));
    });
  })
);
