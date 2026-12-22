# Code Mode cartridge

Run a program against a host-selected list of capabilities. The host owns the list, admission policy and handler services. The cartridge supplies the sandbox and declares one Cloudflare Worker Loader binding, `CODE_SANDBOX`. Each run loads a fresh Dynamic Worker with `globalOutbound: null`. The adapter checks source before loading, locks down guest globals, brokers tool calls over RPC and disposes stubs. It stores no durable data.

## Wire a Worker

Add `@rat-stack/code-mode` as a workspace dependency. Import `toCodeMode` from the package root, pass the allowed capabilities and mount the returned toolkit and layer. Inside the Alchemy Worker initializer, use the Cloudflare entry.

```ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  declareCodeSandbox,
  siteWorkerSandbox,
} from "@rat-stack/code-mode/cloudflare";
import { Effect, Layer } from "effect";

const worker = Effect.gen(function* makeWorker() {
  yield* declareCodeSandbox;
  const environment = yield* Cloudflare.WorkerEnvironment;
  return application.pipe(Layer.provide(siteWorkerSandbox(environment)));
});
```

The declaration runs only during infrastructure construction. The site defaults allow 100 ms CPU, five subrequests, ten seconds elapsed, 64 tool calls and 1 MiB of output per program. For other limits, pass the native binding and options to `layerWorkerLoader`. The guest implementation loads on the first run.

Mischief imports only through `apps/site/src/code-mode.ts`, which exposes `@rat-stack/code-mode/site` to the Worker, legacy MCP object and provider fixtures. The legacy object reads the same environment. The projection, admission machine, Sandbox service identity, subprocess implementation and Lean-checked decisions stay in `@rat-stack/capability` so the CLI can run independently. The cartridge depends on capability in one direction. Use `@rat-stack/code-mode/node` for `layerSubprocess` with NodeServices. Keep it out of Worker graphs.

## Remove the cartridge

Replace the entire contents of `apps/site/src/code-mode.ts` with this fallback.

```ts
export {
  declareCodeSandbox,
  siteSandbox,
} from "@rat-stack/capability/sandbox-off";
```

The declaration becomes a no-op. HTTP and MCP keep their tool contracts and execution fails with `SandboxUnavailable` before any guest or tool runs. To disable the binding while keeping the package, the same exports are available from `@rat-stack/code-mode/off`.

1. Retire the adapter-only site suites `test/code-mode-caps.test.ts` and `test/code-mode-runtime.test.ts`, their fixtures `test/fixtures/code-mode-worker.ts` and `test/fixtures/allowed-guest-globals.ts`, and the runtime suite’s timeout entry in `tools/oxlint/landmines/baseline.json`. Keep the HTTP subprocess and hosted smoke tests.
2. Remove the dependency from `apps/site/package.json` and delete `packages/code-mode`. Refresh the site documentation and inventory, run `pnpm install`, `pnpm git-snapshot` and `pnpm turbo run check test build --summarize`.
3. Review the plan for removal of the binding before deployment. There is no database or queue to drain.

## Check

Run `pnpm --filter @rat-stack/code-mode test` for Node conformance and the disabled adapter. The site runtime suite exercises the same programs in workerd. The core cartridge removal suite compiles a copy of the site with the fallback above and no package link, then verifies that a retained import fails. The site removal suite runs that copy and the CLI, and checks that execution refuses before any tool call.
