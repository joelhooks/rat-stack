import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShelfId } from "./Shelf.id.ts";
import { Country } from "./SwagValues.ts";

export const ShipToCountries = Schema.Array(Country).check(
  Schema.isMaxLength(250)
);

export class ShipToSet extends Domain.Event("ShipToSet", {
  countries: ShipToCountries,
}) {}

export class SetShipTo extends Domain.Command(
  "SetShipTo",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { countries: ShipToCountries },
    events: [ShipToSet],
  },
  {
    description:
      "Replace the countries we ship to. An empty list ships nowhere; requests already received stay.",
  }
) {}
