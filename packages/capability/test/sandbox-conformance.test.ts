import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Schema, Stream } from "effect";
import type { Duration } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { invokeFailure } from "../src/sandbox-invoke.js";
import { Sandbox, diagnosticLedger } from "../src/sandbox-service.js";
import { RUNNER_SOURCE, layerSubprocess } from "../src/sandbox-subprocess.js";
import { toExecuteCapability } from "../src/to-code-mode.js";
import {
  checkSandboxConformance,
  checkSandboxLimits,
  checkSandboxConcurrency,
  checkSandboxHang,
  sandboxTrustChecks,
} from "./fixtures/sandbox-conformance.js";
import {
  ProbeActivity,
  probe,
  probeMetrics,
} from "./fixtures/sandbox-probe.js";

const refusal = () => ({
  ...invokeFailure("ToolCallLimitExceeded", "limit"),
  diagnostic: {
    kind: "ToolCallLimitExceeded" as const,
    message: "limit",
  },
});

const projection = toExecuteCapability([probe, probeMetrics]);

const limited = toExecuteCapability([probe, probeMetrics], {
  maxOutputBytes: 128,
  maxToolCalls: 2,
});

const subprocessLayer = (timeout: Duration.Input) =>
  Layer.merge(
    ProbeActivity.layer,
    layerSubprocess({ timeout }).pipe(Layer.provide(NodeServices.layer))
  );

const TestLayer = subprocessLayer("5 seconds");

const OutputLayer = subprocessLayer("20 seconds");

const decodeRunnerOutput = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Json)
);

const runChild = Effect.fnUntraced(function* runChild(input: {
  readonly code: string;
  readonly outputCap?: number;
  readonly timeoutMillis: number;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const line = `${JSON.stringify({ type: "run", names: [], ...input })}\n`;

  const output = yield* spawner.string(
    ChildProcess.make(
      process.execPath,
      [
        "--permission",
        "--disallow-code-generation-from-strings",
        "--input-type=module",
        "-e",
        RUNNER_SOURCE,
      ],
      {
        env: {},
        extendEnv: false,
        stdin: {
          stream: Stream.succeed(line).pipe(Stream.encodeText),
          endOnDone: false,
        },
      }
    )
  );

  return yield* decodeRunnerOutput(output);
}, Effect.provide(NodeServices.layer));

describe("sandbox conformance", () => {
  it.live("reports an async hang as a timeout", () =>
    checkSandboxHang((code) => projection.capability.handler({ code })).pipe(
      Effect.provide(
        Layer.merge(
          ProbeActivity.layer,
          layerSubprocess({ timeout: "1 second" }).pipe(
            Layer.provide(NodeServices.layer)
          )
        )
      )
    )
  );

  it.live(
    "reports a real CPU timeout even when the program already returned or threw",
    () =>
      Effect.gen(function* reportsCpuTimeouts() {
        for (const code of [
          "while (true) {}",
          'Promise.resolve().then(() => Promise.resolve().then(() => { while (true) {} })); return "masked";',
          'Promise.resolve().then(() => Promise.resolve().then(() => { while (true) {} })); throw new Error("masked");',
        ]) {
          const failure = yield* projection.capability
            .handler({ code })
            .pipe(Effect.flip);

          expect(failure).toMatchObject({ kind: "TimeoutExceeded" });
        }

        const thrown = yield* projection.capability
          .handler({ code: 'throw new Error("plain");' })
          .pipe(Effect.flip);

        expect(thrown).toMatchObject({
          kind: "ExecutionFailure",
          message: "plain",
        });
      }).pipe(
        Effect.provide(
          Layer.merge(
            ProbeActivity.layer,
            layerSubprocess({ timeout: "3 seconds" }).pipe(
              Layer.provide(NodeServices.layer)
            )
          )
        )
      )
  );

  it.live("reports a run with no time left as a timeout, never a throw", () =>
    Effect.gen(function* reportsSpentBudget() {
      for (const code of ['throw new Error("early");', "while (true) {}"]) {
        const failure = yield* projection.capability
          .handler({ code })
          .pipe(Effect.flip);

        expect(failure).toMatchObject({ kind: "TimeoutExceeded" });
      }
    }).pipe(
      Effect.provide(
        Layer.merge(
          ProbeActivity.layer,
          layerSubprocess({ timeout: "1 millis" }).pipe(
            Layer.provide(NodeServices.layer)
          )
        )
      )
    )
  );

  it.live("bounds program output instead of crashing the runner", () =>
    Effect.gen(function* boundsOutput() {
      const flooded = yield* projection.capability.handler({
        code: [
          'const big = "x".repeat(2 ** 27);',
          "let size = big.length;",
          "for (let i = 0; i < 80; i++) {",
          "  try { console.log(big.slice(0, size)); } catch { if (size === 0) break; size = Math.floor(size / 2); }",
          "}",
          'return "ok";',
        ].join("\n"),
      });

      expect(flooded).toMatchObject({ result: "ok", truncated: true });

      const thrown = yield* projection.capability
        .handler({ code: 'throw new Error("x".repeat(2 ** 27));' })
        .pipe(Effect.flip);

      expect(thrown).toMatchObject({ kind: "ExecutionFailure" });

      const large = yield* projection.capability.handler({
        code: 'return "x".repeat(2 ** 25);',
      });

      expect(large).toMatchObject({ truncated: true });
      expect(large.result).toHaveLength(16_000_000);

      const input = yield* projection.capability
        .handler({
          code: 'return await tools.probe({ value: 1, pad: "x".repeat(2 ** 23) });',
        })
        .pipe(Effect.flip);

      expect(input).toMatchObject({
        kind: "ExecutionFailure",
        message: "Tool input is too large",
      });
    }).pipe(Effect.provide(OutputLayer))
  );

  it.live("retains truncation when a logging program times out", () =>
    Effect.gen(function* truncatedTimeout() {
      const spun = yield* projection.capability
        .handler({ code: 'console.log("x".repeat(5000000)); while (true) {}' })
        .pipe(Effect.flip);

      expect(spun).toMatchObject({ kind: "TimeoutExceeded", truncated: true });
    }).pipe(Effect.provide(OutputLayer))
  );

  it.live(
    "refuses every call past the cap with one shared host diagnostic",
    () =>
      Effect.gen(function* refusesFloodedCalls() {
        const flooded = yield* projection.capability
          .handler({
            code: [
              "const settled = await Promise.allSettled(Array.from({ length: 500 }, (_, value) => tools.probe({ value })));",
              'const refused = settled.filter((entry) => entry.status === "rejected");',
              "const ids = new Set(refused.map((entry) => entry.reason.__ratDiagnostic));",
              "if (refused.length !== 498 || ids.size !== 1) return [refused.length, ids.size];",
              "throw refused[refused.length - 1].reason;",
            ].join("\n"),
          })
          .pipe(Effect.flip);

        expect(flooded).toMatchObject({ kind: "ToolCallLimitExceeded" });
      }).pipe(
        Effect.provide(
          Layer.merge(
            ProbeActivity.layer,
            layerSubprocess({ maxToolCalls: 2, timeout: "10 seconds" }).pipe(
              Layer.provide(NodeServices.layer)
            )
          )
        )
      )
  );

  it.live("never flags a null result as cut under a tiny output cap", () =>
    Effect.gen(function* keepsNull() {
      const sandbox = yield* Sandbox;

      const run = yield* sandbox.run("return null;", () =>
        Effect.succeed({ ok: true, value: null })
      );

      expect(run).toMatchObject({ result: null, truncated: false });
    }).pipe(
      Effect.provide(
        layerSubprocess({ maxOutputBytes: 2, timeout: "10 seconds" }).pipe(
          Layer.provide(NodeServices.layer)
        )
      )
    )
  );

  it.effect("refused calls past the call cap share one ledger slot", () =>
    Effect.sync(() => {
      const ledger = diagnosticLedger();

      const ids = Array.from({ length: 1000 }, () => {
        const issued = ledger.issue(refusal());

        return issued.ok ? undefined : issued.diagnosticId;
      });

      const other = ledger.issue(invokeFailure("Boom", "failed"));

      expect(new Set(ids)).toEqual(new Set([0]));
      expect(other).toMatchObject({ diagnosticId: 1 });
    })
  );

  it.live("the runner reports a run with no time left as a timeout", () =>
    Effect.gen(function* runnerSpentBudget() {
      const output = yield* runChild({
        code: 'throw new Error("early");',
        timeoutMillis: 1,
      });

      expect(output).toMatchObject({ reason: "timeout" });
    })
  );

  it.live(
    "the runner cuts oversized Unicode results before a split surrogate",
    () =>
      Effect.gen(function* unicodePrefix() {
        const output = yield* runChild({
          code: 'return "\\u{1F600}".repeat(9000000);',
          outputCap: 8,
          timeoutMillis: 20_000,
        });

        expect(output).toEqual({
          type: "done",
          logs: [],
          resultPrefix: '"😀😀😀',
          truncated: true,
        });
      })
  );

  it.live("runs independent calls with a peak concurrency of eight", () =>
    checkSandboxConcurrency((code) =>
      projection.capability.handler({ code })
    ).pipe(Effect.provide(TestLayer))
  );

  it.effect(
    "adapter call budgets retain their admitted prefix under projection normalization",
    () =>
      Effect.gen(function* preservesAdapterAdmission() {
        const response = yield* projection.capability
          .handler({
            code: "await tools.probe({ value: 1 }); return await tools.probe({ value: 2 });",
          })
          .pipe(Effect.flip);

        expect(response).toMatchObject({
          kind: "ToolCallLimitExceeded",
          toolCalls: ["probe"],
        });
      }).pipe(
        Effect.provide(
          Layer.merge(
            ProbeActivity.layer,
            layerSubprocess({ maxToolCalls: 1, timeout: "5 seconds" }).pipe(
              Layer.provide(NodeServices.layer)
            )
          )
        )
      )
  );

  it.layer(TestLayer)("subprocess", (test) => {
    test.effect("returns the shared success, diagnostic and audit shapes", () =>
      checkSandboxConformance((code) => projection.capability.handler({ code }))
    );

    for (const [name, check] of sandboxTrustChecks) {
      test.effect(name, () =>
        check((code) => projection.capability.handler({ code }))
      );
    }

    test.effect(
      "classifies parse errors and timeouts on the host, not from thrown values",
      () =>
        Effect.gen(function* hostClassifies() {
          for (const forged of [
            'throw Object.assign(new Error("fake"), { name: "SyntaxError" });',
            'throw { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" };',
          ]) {
            const failure = yield* projection.capability
              .handler({ code: forged })
              .pipe(Effect.flip);

            expect(failure).toMatchObject({ kind: "ExecutionFailure" });
          }

          for (const name of ["__execute", "__program", "__deliver"]) {
            const setter = yield* projection.capability
              .handler({
                code: `}); Object.defineProperty(globalThis, "${name}", { set() { throw { spentBudget: true }; } }); (async function () {`,
              })
              .pipe(Effect.flip);

            expect(setter).toMatchObject({ kind: "ParseError", toolCalls: [] });
          }

          for (const [hijack, kind] of [
            [
              "}); let __ratstack = { deliver() {} }; (async function () {",
              "ParseError",
            ],
            [
              'Object.defineProperty(globalThis, "__ratstack", { value: {} }); return 1;',
              "ExecutionFailure",
            ],
          ] as const) {
            const failure = yield* projection.capability
              .handler({ code: hijack })
              .pipe(Effect.flip);

            expect(failure).toMatchObject({ kind });
          }

          const reentry = yield* projection.capability.handler({
            code: '__ratstack.deliver(1, "{\\"ok\\":true,\\"value\\":9}"); __ratstack.start(async () => 5); __ratstack.configure("[]"); return await tools.probe({ value: 3 });',
          });

          expect(reentry).toMatchObject({ result: 3, toolCalls: ["probe"] });
        })
    );

    test.effect("enforces the shared call and output limits", () =>
      checkSandboxLimits((code) => limited.capability.handler({ code }))
    );

    test.effect("sanitizes host defects while retaining admitted calls", () =>
      Effect.gen(function* sanitizesHostFailure() {
        const sandbox = yield* Sandbox;

        const result = yield* sandbox.run("return await tools.fail({});", () =>
          Effect.die(new Error("private-host-secret"))
        );

        expect(result).toMatchObject({
          diagnostic: {
            kind: "ToolFailure",
            message: "Capability execution failed",
            tag: "HostDefect",
          },
          result: null,
          toolCalls: ["fail"],
        });
        expect(JSON.stringify(result)).not.toContain("private-host-secret");
      })
    );

    test.effect("host interruption remains interruption", () =>
      Effect.gen(function* preservesHostInterruption() {
        const sandbox = yield* Sandbox;

        const result = yield* Effect.exit(
          sandbox.run("return await tools.stop({});", () => Effect.interrupt)
        );

        expect(Exit.isFailure(result)).toBe(true);

        if (Exit.isFailure(result)) {
          expect(Cause.hasInterruptsOnly(result.cause)).toBe(true);
        }
      })
    );
  });
});
