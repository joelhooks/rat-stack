import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DriftResolved } from "./drift-resolved.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { UnobservedRepo } from "./unobserved-repo.rejection.ts";
import { RepoId } from "./values.ts";

export class ResolveDrift extends Domain.Command(
  "ResolveDrift",
  {
    target: RepoId,
    middleware: [OperatorToken],
    input: {
      resolvedAt: Schema.DateTimeUtcFromString,
    },
    events: [DriftResolved],
    rejects: [UnobservedRepo],
  },
  {
    description: "Mark repository drift resolved once clean.",
  }
) {}
