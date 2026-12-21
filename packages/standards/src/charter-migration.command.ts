import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { MigrationChartered } from "./migration-chartered.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { UnobservedRepo } from "./unobserved-repo.rejection.ts";
import { RepoId } from "./values.ts";

export class CharterMigration extends Domain.Command(
  "CharterMigration",
  {
    target: RepoId,
    middleware: [OperatorToken],
    input: {
      targetRef: Schema.NonEmptyString,
      charterRef: Schema.NonEmptyString,
      charteredAt: Schema.DateTimeUtcFromString,
    },
    events: [MigrationChartered],
    rejects: [UnobservedRepo],
  },
  {
    description:
      "Record an explicitly chartered migration for a drifting repo.",
  }
) {}
