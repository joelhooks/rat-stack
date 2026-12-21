import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { SurfaceDiff, SurfaceEntry, SurfaceKind } from "./values.ts";

export class SurfaceChanged extends Domain.Event("SurfaceChanged", {
  kind: SurfaceKind,
  sourceUrl: Schema.NonEmptyString,
  previousSha256: Schema.NullOr(Schema.NonEmptyString),
  contentSha256: Schema.NonEmptyString,
  entries: Schema.Array(SurfaceEntry),
  diff: SurfaceDiff,
  observedAt: Schema.DateTimeUtcFromString,
}) {}
