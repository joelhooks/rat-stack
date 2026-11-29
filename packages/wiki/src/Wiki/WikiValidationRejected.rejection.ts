import * as Domain from "@alchemy.run/domain";
import {
  ContentBuildError,
  InvalidWikiCompilerLimit,
  WikiDiagnosticSchema,
} from "@rat-stack/lore/wiki-compiler";
import { Schema } from "effect";

export class WikiValidationRejected extends Domain.Rejection(
  "WikiValidationRejected",
  {
    diagnostics: Schema.Array(
      Schema.Struct({
        ...WikiDiagnosticSchema.fields,
        cause: Schema.optionalKey(
          Schema.Union([ContentBuildError, InvalidWikiCompilerLimit])
        ),
      })
    ),
  },
  {
    httpApiStatus: 422,
    description:
      "The candidate wiki is invalid. Fix the diagnostics before publishing.",
  }
) {}
