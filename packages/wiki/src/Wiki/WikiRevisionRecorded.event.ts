import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Revision } from "./WikiValues.ts";

export class WikiRevisionRecorded extends Domain.Event("WikiRevisionRecorded", {
  revision: Revision,
  restoredRevision: Schema.NullOr(Revision),
  changedPages: Schema.Array(Schema.String),
  changedRedirects: Schema.Array(Schema.String),
}) {}
