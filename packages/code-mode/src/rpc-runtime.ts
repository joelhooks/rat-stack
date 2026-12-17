// oxlint-disable-next-line typescript/triple-slash-reference -- The Worker runtime module has no Node-resolvable declaration of its own.
/// <reference path="./cloudflare-workers.d.ts" />

import { SandboxError } from "@rat-stack/capability/sandbox-port";
import { Context, Effect } from "effect";

export interface WorkerRpcRuntimeService {
  readonly load: Effect.Effect<
    { readonly RpcTarget: new () => object },
    SandboxError
  >;
}

export const WorkerRpcRuntime = Context.Reference<WorkerRpcRuntimeService>(
  "@rat-stack/code-mode/WorkerRpcRuntime",
  {
    defaultValue: () => ({
      load: Effect.tryPromise({
        catch: (error) =>
          new SandboxError({
            reason: "protocol",
            logs: [],
            message: `Unable to load the Cloudflare RPC runtime: ${error instanceof Error ? error.message : String(error)}`,
          }),
        try: () => import("cloudflare:workers"),
      }),
    }),
  }
);
