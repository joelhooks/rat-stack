import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "./operator.middleware.ts";
import { SurfaceChanged } from "./surface-changed.event.ts";
import { SurfaceEntry, SurfaceId, SurfaceKind } from "./values.ts";

export class RecordSnapshot extends Domain.Command(
  "RecordSnapshot",
  {
    target: SurfaceId,
    middleware: [OperatorToken],
    input: {
      kind: SurfaceKind,
      sourceUrl: Schema.NonEmptyString,
      contentSha256: Schema.NonEmptyString,
      entries: Schema.Array(SurfaceEntry),
      observedAt: Schema.DateTimeUtcFromString,
    },
    events: [SurfaceChanged],
    rejects: [],
  },
  {
    description:
      "Record a vendor surface snapshot; emits SurfaceChanged only when the digest changes.",
  }
) {}
