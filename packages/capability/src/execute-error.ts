import { Schema } from "effect";

import { SandboxDiagnostic } from "./sandbox-diagnostic-schema.js";
import { SandboxError } from "./sandbox-error.js";

export class ExecuteError extends Schema.TaggedError<
  ExecuteError,
  { readonly brand: unique symbol }
>()(
  "ExecuteError",
  {
    ...SandboxDiagnostic.fields,
    retry: Schema.Struct({
      started: Schema.Literals(["no", "yes", "unknown"]),
      safe: Schema.Boolean,
    }),
    retryAfterMs: Schema.optionalKey(Schema.Natural),
    scope: Schema.optionalKey(Schema.Literals(["caller", "isolate", "repeat"])),
    logs: Schema.Array(Schema.String),
    toolCalls: Schema.Array(Schema.String),
    truncated: Schema.Boolean,
  },
  { httpApiStatus: 422 }
) {}

export const ExecuteFailure = Schema.Union([SandboxError, ExecuteError]);
