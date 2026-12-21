import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ChangeDecided } from "./change-decided.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { UnknownSnapshot } from "./unknown-snapshot.rejection.ts";
import { SurfaceId } from "./values.ts";

export class DecideChange extends Domain.Command(
  "DecideChange",
  {
    target: SurfaceId,
    middleware: [OperatorToken],
    input: {
      contentSha256: Schema.NonEmptyString,
      decision: Schema.Literals(["keep", "snooze", "route-to-desk"]),
      reason: Schema.NonEmptyString,
      targetDesk: Schema.NullOr(Schema.NonEmptyString),
      decidedAt: Schema.DateTimeUtcFromString,
    },
    events: [ChangeDecided],
    rejects: [UnknownSnapshot],
  },
  {
    description:
      "Record an operator decision (keep, snooze, or route-to-desk) for a recorded vendor surface change.",
  }
) {}
