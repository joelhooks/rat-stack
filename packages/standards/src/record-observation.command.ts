import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ObservationRecorded } from "./observation-recorded.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { PinDrift, RepoId, RepoMetrics } from "./values.ts";

export class RecordObservation extends Domain.Command(
  "RecordObservation",
  {
    target: RepoId,
    middleware: [OperatorToken],
    input: {
      source: Schema.NonEmptyString,
      observedAt: Schema.DateTimeUtcFromString,
      baselineRef: Schema.NonEmptyString,
      pinDrifts: Schema.Array(PinDrift),
      metrics: RepoMetrics,
    },
    events: [ObservationRecorded],
    rejects: [],
  },
  {
    description:
      "Record the first standards observation for a repository from a source on a UTC day.",
  }
) {}
