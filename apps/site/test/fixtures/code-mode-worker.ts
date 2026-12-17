import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  ExecuteInput,
  ExecuteResult,
  ExecuteFailure,
  toExecuteCapability,
} from "@rat-stack/capability/code-mode";
import {
  CodeModeAdmission,
  openAdmissionWindow,
} from "@rat-stack/capability/code-mode/admission";
import { defineContract } from "@rat-stack/capability/contract";
import { toHttpApi } from "@rat-stack/capability/http-api";
import { implement } from "@rat-stack/capability/implement";
import { AssetReadError } from "@rat-stack/core/contracts";
import * as AlchemyHttp from "alchemy/Http";
import { Context, Effect, Layer, Schema, Schedule } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import {
  ProbeActivity,
  probe,
  probeMetrics,
} from "../../../../packages/capability/test/fixtures/sandbox-probe.js";
import { staticAssetGeneration } from "../../src/bundled-content.generated.js";
import {
  contentLayer,
  execute,
  search,
  read,
} from "../../src/capabilities/index.js";
import { privateObservability } from "../../src/observability.js";
import { layerWorkerLoader, sandboxLimits } from "../../src/sandbox-loader.js";
import type { WorkerLoaderBinding } from "../../src/sandbox-worker-loader.js";
import { StaticAssets } from "../../src/static-assets.js";
import { workerAssetsLayer } from "../../src/worker-content.js";

const ProbeCaller = Context.Reference<string>(
  "@rat-stack/site/test/fixtures/code-mode-worker/ProbeCaller",
  { defaultValue: () => "fixture" }
);

const callerFromRequest = {
  failure: Schema.Never,
  tag: ProbeCaller,
  from: (request: HttpServerRequest.HttpServerRequest) =>
    Effect.succeed(request.headers["x-probe-caller"] ?? "fixture"),
};

export const AdmissionBalance = Schema.Struct({
  starts: Schema.Natural,
  finishes: Schema.Natural,
  refused: Schema.Natural,
  active: Schema.Natural,
  completed: Schema.Natural,
  failed: Schema.Natural,
  timedOut: Schema.Natural,
  interrupted: Schema.Natural,
  hostLoss: Schema.Natural,
  toolsActive: Schema.Natural,
  mismatch: Schema.Boolean,
});

const assetProbeContract = defineContract("assetProbe", {
  description: "Prime local assets without loading content caches",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: Schema.Finite,
});

const assetProbe = implement(assetProbeContract, () =>
  StaticAssets.use((assets) => assets.read("/favicon.svg")).pipe(
    Effect.map((bytes) => bytes.byteLength)
  )
);

const probeExecute = toExecuteCapability([probe, probeMetrics], {
  pathFor: (name) => `fixture.${name}`,
});

const limitedExecute = toExecuteCapability([probe, probeMetrics], {
  maxOutputBytes: 128,
  maxToolCalls: 2,
});

const sandboxProbeContract = defineContract("sandboxProbe", {
  description: "Run the shared sandbox conformance programs",
  failure: ExecuteFailure,
  input: ExecuteInput,
  output: ExecuteResult,
});

const sandboxProbe = implement(
  sandboxProbeContract,
  probeExecute.capability.handler
);

const sandboxLimitedContract = defineContract("sandboxLimited", {
  description: "Run the shared sandbox limit conformance programs",
  failure: ExecuteFailure,
  input: ExecuteInput,
  output: ExecuteResult,
});

const sandboxLimited = implement(
  sandboxLimitedContract,
  limitedExecute.capability.handler
);

const sandboxSetupProbeContract = defineContract("sandboxSetupProbe", {
  description: "Refuse startup when a forbidden guest global is locked",
  failure: ExecuteFailure,
  input: ExecuteInput,
  output: ExecuteResult,
});

const withLockedGuestGlobal = (
  binding: WorkerLoaderBinding
): WorkerLoaderBinding => ({
  load: (code) =>
    binding.load({
      ...code,
      modules: {
        ...code.modules,
        [code.mainModule]: `Object.defineProperty(globalThis, "connect", { value: "fixture", configurable: false });\n${code.modules[code.mainModule]}`,
        "program.js": `${code.modules["program.js"]}\nthrow new Error("The refused guest module evaluated");`,
      },
    }),
});

export default class CodeModeWorker extends Cloudflare.Worker<CodeModeWorker>()(
  "CodeModeWorker",
  {
    assets: {
      directory: new URL(
        `../../dist/content/assets/${staticAssetGeneration}`,
        import.meta.url
      ).pathname,
      htmlHandling: "none",
      runWorkerFirst: true,
    },
    compatibility: { date: "2026-05-28" },
    dev: { port: 0 },
    main: import.meta.url,
    observability: privateObservability,
  },
  Effect.gen(function* makeCodeModeWorker() {
    if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
      yield* Cloudflare.WorkerLoader("CODE_SANDBOX");
    }

    const environment = yield* Cloudflare.WorkerEnvironment;

    // SAFETY: CODE_SANDBOX is the native worker_loader binding declared by this test Worker.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Alchemy types the test Worker environment as a dictionary, so the binding needs one boundary cast.
    const bindings = environment as {
      readonly CODE_SANDBOX: WorkerLoaderBinding;
    };

    const setupSandbox = layerWorkerLoader(
      withLockedGuestGlobal(bindings.CODE_SANDBOX),
      sandboxLimits
    );

    const sandboxSetupProbe = implement(sandboxSetupProbeContract, (input) =>
      probeExecute.capability.handler(input).pipe(Effect.provide(setupSandbox))
    );

    const gate = yield* openAdmissionWindow({
      repeats: 1,
      repeatMs: 60_000,
      intervalMs: 120_000,
      callerLimit: 2,
    });

    const admissionBalance = implement(
      defineContract("admissionBalance", {
        description: "Read the fixture's admission and RPC counters",
        failure: Schema.Never,
        input: Schema.Struct({}),
        output: AdmissionBalance,
      }),
      () =>
        Effect.gen(function* counters() {
          const activity = yield* ProbeActivity;

          return {
            ...(yield* gate.balance),
            toolsActive: (yield* activity.read(false)).active,
          };
        })
    );

    const heldProbe = implement(probe.contract, ({ value }) =>
      ProbeActivity.use((activity) =>
        activity.around(
          gate.balance.pipe(
            Effect.repeat({
              schedule: Schedule.spaced("10 millis"),
              until: (state) => state.refused >= 2,
            }),
            Effect.as(value)
          )
        )
      )
    );

    const unavailable = implement(
      defineContract("unavailable", {
        description: "Fail before sandbox load without a binding",
        failure: ExecuteFailure,
        input: ExecuteInput,
        output: ExecuteResult,
      }),
      (input) =>
        probeExecute.capability
          .handler(input)
          .pipe(Effect.provide(layerWorkerLoader()))
    );

    const admissionProbe = implement(
      defineContract("admissionProbe", {
        description: "Exercise isolate-local admission across requests",
        failure: ExecuteFailure,
        input: ExecuteInput,
        output: ExecuteResult,
      }),
      (input) =>
        ProbeCaller.use((caller) =>
          toExecuteCapability([heldProbe, probeMetrics], {
            host: {
              caller,
              visible: (contract) =>
                contract.name === "probe" || caller === "left",
              authorize: (request) =>
                Effect.succeed(request.caller === caller ? "allow" : "deny"),
            },
          })
            .capability.handler(input)
            .pipe(Effect.provideService(CodeModeAdmission, gate))
        )
    );

    const projection = toHttpApi(
      "CodeModeTest",
      [
        execute,
        search,
        read,
        assetProbe,
        sandboxProbe,
        sandboxLimited,
        sandboxSetupProbe,
        admissionProbe,
        admissionBalance,
        unavailable,
      ],
      { prefix: "/api", provide: [callerFromRequest] }
    );

    return {
      fetch: yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(projection.api).pipe(
          Layer.provide(projection.layer),
          Layer.provide(ProbeActivity.layer),
          Layer.provide(
            Layer.merge(
              workerAssetsLayer,
              contentLayer.pipe(Layer.provide(workerAssetsLayer))
            )
          ),
          Layer.provide(AlchemyHttp.Platform),
          Layer.provide(layerWorkerLoader(bindings.CODE_SANDBOX, sandboxLimits))
        )
      ).pipe(Effect.orDie),
    };
  })
) {}
