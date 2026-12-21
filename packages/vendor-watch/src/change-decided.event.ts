import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class ChangeDecided extends Domain.Event("ChangeDecided", {
  contentSha256: Schema.NonEmptyString,
  decision: Schema.Literals(["keep", "snooze", "route-to-desk"]),
  reason: Schema.NonEmptyString,
  targetDesk: Schema.NullOr(Schema.NonEmptyString),
  decidedAt: Schema.DateTimeUtcFromString,
}) {}
