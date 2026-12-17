import { Cause, Effect, Option, Schema } from "effect";

import { DIAGNOSTIC_TAG_MAX } from "./sandbox-diagnostic-schema.js";
import { modelSafeMessage } from "./sandbox-diagnostic.js";
import type { SandboxDiagnosticData } from "./sandbox-diagnostic.js";
import { SandboxError } from "./sandbox-error.js";
import { snapshotInput } from "./sandbox-input.js";
import { invokeFailure } from "./sandbox-invoke.js";
import { boundOutput, jsonPrefix, resolveLimits } from "./sandbox-limits.js";
import type { SandboxLimits } from "./sandbox-limits.js";
import type { Invoke, SandboxRun } from "./sandbox-service.js";

const UNKNOWN_TOOL_NAME_BYTES = 64;

const boundDiagnostic = ({
  kind,
  message,
  tag,
  line,
  column,
}: SandboxDiagnosticData): SandboxDiagnosticData => {
  const detail = { kind, message: modelSafeMessage(message) };

  const bounded =
    line === undefined || column === undefined
      ? detail
      : { ...detail, line, column };

  return tag === undefined
    ? bounded
    : {
        ...bounded,
        tag: jsonPrefix(modelSafeMessage(tag), DIAGNOSTIC_TAG_MAX),
      };
};

const diagnosticOf = (error: SandboxError): SandboxDiagnosticData => {
  if (error.diagnostic !== undefined) {
    return boundDiagnostic(error.diagnostic);
  }

  if (error.reason === "timeout") {
    return {
      kind: "TimeoutExceeded",
      message: "The program exceeded its execution timeout",
    };
  }

  if (error.reason === "threw") {
    return {
      kind: "ExecutionFailure",
      message: modelSafeMessage(error.message),
    };
  }

  return {
    kind: "HostFailure",
    message: "The sandbox could not complete the program",
  };
};

const toolCallLimitMessage = (limit: number): string =>
  `The program exceeded its limit of ${limit} tool calls. Each run admits at most that many calls. Fix: combine lookups into fewer calls, or split the work across several programs.`;

export const sandboxRunner = (
  run: (
    code: string,
    invoke: Invoke,
    names: readonly string[],
    limits: SandboxLimits,
    input: Schema.Json
  ) => Effect.Effect<SandboxRun, SandboxError>,
  defaults: SandboxLimits = {}
) => {
  const configured = resolveLimits(defaults);

  return (
    code: string,
    invoke: Invoke,
    names: readonly string[] = [],
    overrides: SandboxLimits = {},
    data: Schema.Json = null
  ): Effect.Effect<SandboxRun, SandboxError> => {
    const limits = resolveLimits({
      maxCodeBytes: overrides.maxCodeBytes ?? configured.maxCodeBytes,
      maxOutputBytes: overrides.maxOutputBytes ?? configured.maxOutputBytes,
      maxToolCalls: overrides.maxToolCalls ?? configured.maxToolCalls,
    });

    const known = new Set([...names, "$codemode.search"]);

    return Effect.gen(function* normalizedSandboxRun() {
      const toolCalls: string[] = [];
      let nameTruncated = false;

      const recorded = (name: string): string => {
        const kept = known.has(name)
          ? name
          : jsonPrefix(name, UNKNOWN_TOOL_NAME_BYTES);

        nameTruncated ||= kept !== name;

        return kept;
      };

      const recordedCalls = (calls: readonly string[] | undefined): string[] =>
        calls === undefined
          ? [...toolCalls]
          : calls.slice(0, limits.maxToolCalls).map(recorded);

      const admitted: Invoke = (name, input) => {
        if (
          limits.maxToolCalls !== undefined &&
          toolCalls.length >= limits.maxToolCalls
        ) {
          const message = toolCallLimitMessage(limits.maxToolCalls);
          const failure = invokeFailure("ToolCallLimitExceeded", message);

          return Effect.succeed({
            ...failure,
            diagnostic: { kind: "ToolCallLimitExceeded", message },
          });
        }

        toolCalls.push(recorded(name));

        const snapshot = snapshotInput(input);

        return snapshot === null
          ? Effect.succeed(
              invokeFailure(
                "InvalidInput",
                "Tool input was refused. It must be bounded plain JSON without reserved keys or credentials. Fix: check the tool's `input`."
              )
            )
          : invoke(name, snapshot.value);
      };

      const outcome = yield* run(code, admitted, names, limits, data).pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(Schema.Json)(value.result).pipe(
            Effect.map((result): SandboxRun => ({
              ...value,
              diagnostic: value.diagnostic ?? null,
              result,
              toolCalls: recordedCalls(value.toolCalls),
            })),
            Effect.orElseSucceed((): SandboxRun => ({
              diagnostic: {
                kind: "InvalidDataValue",
                message: "Return a JSON-safe value from the program",
              },
              logs: value.logs,
              result: null,
              toolCalls: recordedCalls(value.toolCalls),
              truncated: value.truncated === true,
            }))
          )
        ),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => {
            const error = Option.filter(
              Cause.findErrorOption(cause),
              Schema.is(SandboxError)
            );

            return Effect.succeed<SandboxRun>({
              diagnostic: Option.match(error, {
                onNone: (): SandboxDiagnosticData =>
                  toolCalls.length > 0
                    ? {
                        kind: "ToolFailure",
                        message: "Capability execution failed",
                        tag: "HostDefect",
                      }
                    : {
                        kind: "HostFailure",
                        message: "The sandbox could not complete the program",
                      },
                onSome: diagnosticOf,
              }),
              logs: Option.match(error, {
                onNone: () => [],
                onSome: (failure) => failure.logs,
              }),
              result: null,
              toolCalls: [...toolCalls],
              truncated: Option.match(error, {
                onNone: () => false,
                onSome: (failure) => failure.truncated === true,
              }),
            });
          }
        )
      );

      const { diagnostic } = outcome;

      return boundOutput(
        {
          ...outcome,
          diagnostic:
            diagnostic === null || diagnostic === undefined
              ? null
              : boundDiagnostic(diagnostic),
          truncated: nameTruncated || outcome.truncated === true,
        },
        limits.maxOutputBytes
      );
    });
  };
};
