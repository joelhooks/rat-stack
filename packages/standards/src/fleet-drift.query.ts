import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { InvalidStandardsInput } from "./invalid-standards-input.rejection.ts";
import { Operator } from "./operator.context.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { StandardsIndex } from "./standards-index.projection.ts";
import { StandardsStore } from "./standards-store.ts";
import { StandardsUnavailable } from "./standards-unavailable.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { FleetDriftEntry } from "./values.ts";

export class FleetDrift extends Domain.Query(
  "FleetDrift",
  {
    input: {
      includeClean: Schema.optionalKey(Schema.Boolean),
    },
    success: FleetDriftEntry,
    paged: true,
    waitsFor: [StandardsIndex],
    middleware: [OperatorToken],
    rejects: [Unauthorized, StandardsUnavailable, InvalidStandardsInput],
  },
  {
    description:
      "Page repositories with active standards drift or full fleet parity status.",
  }
) {}

export const FleetDriftLive = FleetDrift.toLayer(
  Effect.gen(function* fleetDriftHandler() {
    const store = yield* StandardsStore;

    return Effect.fn("FleetDrift.handle")(function* handle(input, page) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return yield* store.fleetDrift(input, page);
    });
  }),
  { take: { default: 50, max: 200 } }
);
