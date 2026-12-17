import { Match } from "effect";

import type { SandboxDiagnosticData } from "./sandbox-diagnostic-schema.js";
import { modelSafeMessage } from "./sandbox-diagnostic.js";
import type { InvokeOutcome } from "./sandbox-service.js";

export const invokeFailure = (tag: string, message: string): InvokeOutcome => ({
  diagnostic: {
    kind: Match.value(tag).pipe(
      Match.when("UnknownCapability", () => "UnknownTool" as const),
      Match.when("PermissionDenied", () => "PermissionDenied" as const),
      Match.when("InvalidInput", () => "InvalidToolInput" as const),
      Match.when("UnencodableOutput", () => "InvalidToolOutput" as const),
      Match.orElse(() => "ToolFailure" as const)
    ),
    message: modelSafeMessage(message),
    tag,
  },
  error: { _tag: tag, message: modelSafeMessage(message) },
  ok: false,
});

export type WireOutcome =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: unknown;
      readonly diagnosticId?: number;
    };

export const diagnosticLedger = () => {
  const issued: SandboxDiagnosticData[] = [];
  let limitSlot: number | undefined;

  const slotFor = (diagnostic: SandboxDiagnosticData): number => {
    if (diagnostic.kind !== "ToolCallLimitExceeded") {
      return issued.push(diagnostic) - 1;
    }

    limitSlot ??= issued.push(diagnostic) - 1;

    return limitSlot;
  };

  return {
    issue: (outcome: InvokeOutcome): WireOutcome => {
      if (outcome.ok) {
        return outcome;
      }

      if (outcome.diagnostic === undefined) {
        return { error: outcome.error, ok: false };
      }

      return {
        diagnosticId: slotFor(outcome.diagnostic),
        error: outcome.error,
        ok: false,
      };
    },
    resolve: (id: number | undefined): SandboxDiagnosticData | undefined =>
      id === undefined ? undefined : issued[id],
  };
};
