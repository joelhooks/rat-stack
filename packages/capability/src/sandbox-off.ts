import { Effect, Layer } from "effect";

import { Sandbox, SandboxError } from "./sandbox-port.js";

export const declareCodeSandbox = Effect.void;

export const siteSandbox = (_environment: {
  readonly CODE_SANDBOX?: unknown;
}): Layer.Layer<Sandbox> => {
  const message =
    "Code mode is unavailable. This Worker has no sandbox binding. Fix: configure `CODE_SANDBOX` before retrying.";

  return Layer.succeed(Sandbox, {
    run: Effect.fn("Sandbox.unavailable")(() =>
      Effect.fail(
        new SandboxError({
          reason: "protocol",
          logs: [],
          message,
          diagnostic: {
            kind: "HostFailure",
            tag: "SandboxUnavailable",
            message,
          },
        })
      )
    ),
  });
};
