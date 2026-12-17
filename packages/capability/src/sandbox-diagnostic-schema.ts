import { Schema } from "effect";

export const DIAGNOSTIC_TAG_MAX = 128;

export const SandboxDiagnostic = Schema.Struct({
  kind: Schema.Literals([
    "ParseError",
    "LoopDetected",
    "RateLimited",
    "ExecutionFailure",
    "UnknownTool",
    "PermissionDenied",
    "InvalidToolInput",
    "InvalidToolOutput",
    "InvalidDataValue",
    "ToolFailure",
    "TimeoutExceeded",
    "ToolCallLimitExceeded",
    "HostFailure",
  ]),
  message: Schema.String,
  line: Schema.optionalKey(Schema.Natural),
  column: Schema.optionalKey(Schema.Natural),
  tag: Schema.optional(
    Schema.String.check(Schema.isMaxLength(DIAGNOSTIC_TAG_MAX))
  ),
});

export type SandboxDiagnosticData = typeof SandboxDiagnostic.Type;
