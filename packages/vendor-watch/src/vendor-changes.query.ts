import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { InvalidVendorWatchInput } from "./invalid-vendor-watch-input.rejection.ts";
import { Operator } from "./operator.context.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { VendorChangeEntry } from "./values.ts";
import { VendorWatchIndex } from "./vendor-watch-index.projection.ts";
import { VendorWatchStore } from "./vendor-watch-store.ts";
import { VendorWatchUnavailable } from "./vendor-watch-unavailable.rejection.ts";

export class VendorChanges extends Domain.Query(
  "VendorChanges",
  {
    input: {
      pendingOnly: Schema.optionalKey(Schema.Boolean),
    },
    success: VendorChangeEntry,
    paged: true,
    waitsFor: [VendorWatchIndex],
    middleware: [OperatorToken],
    rejects: [Unauthorized, VendorWatchUnavailable, InvalidVendorWatchInput],
  },
  {
    description:
      "List observed vendor surface diffs, newest first, optionally filtered to untriaged changes.",
  }
) {}

export const VendorChangesLive = VendorChanges.toLayer(
  Effect.gen(function* vendorChangesHandler() {
    const store = yield* VendorWatchStore;

    return Effect.fn("VendorChanges.handle")(function* handle(input, page) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return yield* store.changes(input, page);
    });
  }),
  { take: { default: 50, max: 200 } }
);
