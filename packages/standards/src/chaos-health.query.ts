import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ChaosDrillIndex } from "./chaos-drill-index.projection.ts";
import { InvalidStandardsInput } from "./invalid-standards-input.rejection.ts";
import { Operator } from "./operator.context.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { StandardsStore } from "./standards-store.ts";
import { StandardsUnavailable } from "./standards-unavailable.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { ChaosHealthEntry } from "./values.ts";

export class ChaosHealth extends Domain.Query(
  "ChaosHealth",
  {
    input: {
      alarmsOnly: Schema.optionalKey(Schema.Boolean),
    },
    success: ChaosHealthEntry,
    paged: true,
    waitsFor: [ChaosDrillIndex],
    middleware: [OperatorToken],
    rejects: [Unauthorized, StandardsUnavailable, InvalidStandardsInput],
  },
  {
    description:
      "Page measured RTO budgets and active chaos-drill alarms across all recovery rungs.",
  }
) {}

export const ChaosHealthLive = ChaosHealth.toLayer(
  Effect.gen(function* chaosHealthHandler() {
    const store = yield* StandardsStore;

    return Effect.fn("ChaosHealth.handle")(function* handle(input, page) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return yield* store.chaosHealth(input, page);
    });
  }),
  { take: { default: 50, max: 200 } }
);
