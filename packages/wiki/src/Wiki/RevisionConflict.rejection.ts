import * as Domain from "@alchemy.run/domain";

import { Revision } from "./WikiValues.ts";

export class RevisionConflict extends Domain.Rejection(
  "RevisionConflict",
  {
    expected: Revision,
    actual: Revision,
  },
  {
    httpApiStatus: 409,
    description:
      "The wiki head changed. Read the new revision, update the batch, and retry.",
  }
) {}
