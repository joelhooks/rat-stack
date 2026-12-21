import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { PinDrift, RepoMetrics } from "./values.ts";

export class ObservationRecorded extends Domain.Event("ObservationRecorded", {
  source: Schema.NonEmptyString,
  observedAt: Schema.DateTimeUtcFromString,
  observationKey: Schema.NonEmptyString,
  baselineRef: Schema.NonEmptyString,
  pinDrifts: Schema.Array(PinDrift),
  metrics: RepoMetrics,
  drifting: Schema.Boolean,
}) {}
