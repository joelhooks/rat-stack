import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class DriftResolved extends Domain.Event("DriftResolved", {
  resolvedAt: Schema.DateTimeUtcFromString,
}) {}
