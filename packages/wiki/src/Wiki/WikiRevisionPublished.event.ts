import * as Domain from "@alchemy.run/domain";
import { WikiDiagnosticSchema } from "@rat-stack/lore/wiki-compiler";
import { Schema } from "effect";

import { RevisionDelta } from "./WikiValues.ts";

export class WikiRevisionPublished extends Domain.Event(
  "WikiRevisionPublished",
  {
    delta: RevisionDelta,
    warnings: Schema.Array(WikiDiagnosticSchema),
  }
) {}
