/* oxlint-disable eslint/max-classes-per-file -- Every way the shared model says no, in one place. */
import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export const AgentName = Schema.NonEmptyString.check(Schema.isMaxLength(200));

export const RegionName = Schema.NonEmptyString.check(Schema.isMaxLength(120));

export const Moment = Schema.Natural.annotate({
  description: "Milliseconds since the Unix epoch",
});

export class StaleRevision extends Domain.Rejection(
  "StaleRevision",
  {
    by: AgentName,
    did: Schema.String,
    revision: Schema.Natural,
    parts: Schema.Array(Schema.String),
  },
  {
    description:
      "Somebody changed something this move read or wrote, after the version it was made on. Look again and redo it.",
  }
) {}

export class RegionClaimed extends Domain.Rejection(
  "RegionClaimed",
  { region: RegionName, by: AgentName, until: Moment },
  {
    description:
      "Another agent holds that region. Ask them for it, or work elsewhere.",
  }
) {}

export class SeamNeedsBoth extends Domain.Rejection(
  "SeamNeedsBoth",
  { seam: RegionName, waitingFor: Schema.Array(AgentName) },
  {
    description:
      "That move would change a seam. Both sides have to agree first, or the director.",
  }
) {}

export class BuiltOn extends Domain.Rejection(
  "BuiltOn",
  { by: AgentName, did: Schema.String, revision: Schema.Natural },
  {
    description:
      "Somebody has already built on that move, so it can't be undone.",
  }
) {}

export class MorphApproved extends Domain.Rejection(
  "MorphApproved",
  { morph: Schema.String, by: AgentName },
  {
    description:
      "That morph has been approved. Its owner or the director can reopen it, and say why.",
  }
) {}

export class NotYours extends Domain.Rejection(
  "NotYours",
  { what: Schema.String, belongsTo: AgentName },
  { description: "Only its owner, or the director, can do that." }
) {}

export class Unknown extends Domain.Rejection(
  "Unknown",
  { what: Schema.String },
  { description: "The shared model has nothing by that name." }
) {}

export class PointsLocked extends Domain.Rejection(
  "PointsLocked",
  { lock: Schema.String, by: AgentName },
  {
    description:
      "That would move points in a name another agent has locked. Ask them, or have the points shared as a seam.",
  }
) {}

export class VersionNeeded extends Domain.Rejection(
  "VersionNeeded",
  { what: Schema.String, by: AgentName, revision: Schema.Natural },
  {
    description:
      "Somebody else made what this would replace, and the move doesn't say which version it was made on.",
  }
) {}
