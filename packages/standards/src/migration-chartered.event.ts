import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class MigrationChartered extends Domain.Event("MigrationChartered", {
  targetRef: Schema.NonEmptyString,
  charterRef: Schema.NonEmptyString,
  charteredAt: Schema.DateTimeUtcFromString,
}) {}
