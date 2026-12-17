import { Option, Schema } from "effect";

import { AuthorizationDenied } from "./authorization-denied.js";
import type { SandboxDiagnosticData } from "./sandbox-diagnostic-schema.js";

export { SandboxDiagnostic } from "./sandbox-diagnostic-schema.js";

export type { SandboxDiagnosticData } from "./sandbox-diagnostic-schema.js";

export const modelSafeMessage = (message: string): string =>
  message
    .replaceAll(
      /\/(?:Users|home|private|tmp|var\/folders)\/[^\s"'`]+/gu,
      "<redacted-path>"
    )
    .slice(0, 512);

const FailureInfo = Schema.Union([
  AuthorizationDenied,
  Schema.Struct({
    _tag: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
]);

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Capability failures arrive erased at this schema-decoding boundary.
export const toolDiagnostic = (failure: unknown): SandboxDiagnosticData =>
  Option.match(Schema.decodeUnknownOption(FailureInfo)(failure), {
    onNone: () => ({
      kind: "ToolFailure",
      message: "Capability execution failed",
    }),
    onSome: (decoded) =>
      Schema.is(AuthorizationDenied)(decoded)
        ? {
            kind: "PermissionDenied",
            tag: "PermissionDenied",
            message:
              "Permission denied. This action is unavailable. Fix: choose an allowed tool with `search`.",
          }
        : {
            kind: "ToolFailure",
            message: modelSafeMessage(
              decoded.message ??
                `Capability failed${decoded._tag === undefined ? "" : ` (${decoded._tag})`}`
            ),
            tag: decoded._tag,
          },
  });
