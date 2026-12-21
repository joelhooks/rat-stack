import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DriftAcknowledged } from "./drift-acknowledged.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { UnobservedRepo } from "./unobserved-repo.rejection.ts";
import { RepoId } from "./values.ts";

export class AcknowledgeDrift extends Domain.Command(
  "AcknowledgeDrift",
  {
    target: RepoId,
    middleware: [OperatorToken],
    input: {
      reason: Schema.NonEmptyString,
      acknowledgedAt: Schema.DateTimeUtcFromString,
    },
    events: [DriftAcknowledged],
    rejects: [UnobservedRepo],
  },
  {
    description:
      "Explicitly record flag-not-fix acknowledgement for current repository drift.",
  }
) {}
