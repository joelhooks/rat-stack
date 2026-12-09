import * as Domain from "@alchemy.run/domain";
import { it } from "@effect/vitest";
import { expect } from "vitest";

import { Swag } from "../src/Swag.model.ts";

it("has a complete model declaration", () => {
  expect(Domain.verify(Swag)).toEqual([]);
});
