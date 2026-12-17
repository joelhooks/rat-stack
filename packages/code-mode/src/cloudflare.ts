import * as Cloudflare from "@alchemy.run/cloudflare";
import { siteSandbox } from "@rat-stack/capability/sandbox-off";
import { resolveLimits, Sandbox } from "@rat-stack/capability/sandbox-port";
import { Duration, Effect, Layer } from "effect";

import type {
  WorkerLoaderBinding,
  WorkerLoaderSandboxOptions,
} from "./sandbox-worker-loader.js";

export const sandboxLimits: WorkerLoaderSandboxOptions = {
  compatibilityDate: "2026-05-28",
  cpuMs: 100,
  maxOutputBytes: 1_048_576,
  maxToolCalls: 64,
  subRequests: 5,
  timeout: "10 seconds",
};

export const layerWorkerLoader = (
  loader?: WorkerLoaderBinding,
  options: WorkerLoaderSandboxOptions = {}
): Layer.Layer<Sandbox> => {
  if (loader === undefined) {
    return siteSandbox({});
  }

  const timeout = Duration.fromInputUnsafe(options.timeout ?? "10 seconds");

  const configured = resolveLimits(options);

  const runtimeOptions: WorkerLoaderSandboxOptions = {
    ...configured,
    compatibilityDate: options.compatibilityDate ?? "2026-05-28",
    get cpuMs() {
      return options.cpuMs;
    },
    get subRequests() {
      return options.subRequests;
    },
    timeout,
  };

  const run: Sandbox["Service"]["run"] = (code, invoke, names, limits, input) =>
    Effect.suspend(() => {
      const loaded = import("./sandbox-worker-loader.js");

      return Effect.promise(loaded.finally.bind(loaded, undefined)).pipe(
        Effect.flatMap((runtime) =>
          Sandbox.use((sandbox) =>
            sandbox.run(code, invoke, names, limits, input)
          ).pipe(
            Effect.provide(runtime.layerWorkerLoader(loader, runtimeOptions))
          )
        )
      );
    });

  return Layer.succeed(Sandbox, { run });
};

export type {
  WorkerDispatcher,
  WorkerLoaderBinding,
  WorkerLoaderSandboxOptions,
} from "./sandbox-worker-loader.js";

export const declareCodeSandbox = Effect.gen(function* declareCodeSandbox() {
  if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
    yield* Cloudflare.WorkerLoader("CODE_SANDBOX");
  }
});

export const siteWorkerSandbox = (
  environment: Cloudflare.WorkerEnvironment["Service"]
) => {
  // SAFETY: Alchemy supplies the native Worker Loader declared above in its untyped environment.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The native loader is available only inside workerd.
  const loader = environment.CODE_SANDBOX as WorkerLoaderBinding | undefined;

  return layerWorkerLoader(loader, sandboxLimits);
};
