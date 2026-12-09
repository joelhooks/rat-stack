import * as Domain from "@alchemy.run/domain";

import { Country } from "./SwagValues.ts";

export class NotShippingThere extends Domain.Rejection(
  "NotShippingThere",
  { country: Country },
  { httpApiStatus: 422, description: "We do not ship to that country yet." }
) {}
