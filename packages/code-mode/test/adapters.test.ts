import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { checkSandboxConformance } from "../../capability/test/fixtures/sandbox-conformance.js";
import {
  probe,
  ProbeActivity,
} from "../../capability/test/fixtures/sandbox-probe.js";
import { Sandbox, toExecuteCapability } from "../src/index.js";
import { layerSubprocess } from "../src/node.js";
import { declareCodeSandbox, siteSandbox } from "../src/off.js";

const projection = toExecuteCapability([probe]);

it.effect("runs the shared conformance programs through the Node entry", () =>
  checkSandboxConformance((code) =>
    projection.capability.handler({ code })
  ).pipe(
    Effect.provide(
      Layer.merge(
        ProbeActivity.layer,
        layerSubprocess({ timeout: "5 seconds" })
      ).pipe(Layer.provide(NodeServices.layer))
    )
  )
);

it.effect(
  "the off seam refuses execution even with a stale loader binding",
  () =>
    Effect.gen(function* refuseExecution() {
      yield* declareCodeSandbox;

      const sandbox = yield* Sandbox;

      const error = yield* sandbox
        .run("return 1", () => Effect.die("unexpected invocation"))
        .pipe(Effect.flip);

      expect(error.diagnostic).toMatchObject({
        kind: "HostFailure",
        tag: "SandboxUnavailable",
      });
    }).pipe(
      Effect.provide(
        siteSandbox({
          CODE_SANDBOX: { load: () => Effect.die("unexpected load") },
        })
      )
    )
);
