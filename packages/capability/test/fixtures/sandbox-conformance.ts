import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { ExecuteError } from "../../src/execute-error.js";
import type { ExecuteResult } from "../../src/to-code-mode.js";

type Execute<R, E> = (
  code: string
) => Effect.Effect<typeof ExecuteResult.Type, E, R>;

export const checkSandboxConformance = Effect.fnUntraced(
  function* checkSandboxConformance<R, E>(execute: Execute<R, E>) {
    const success = yield* execute(
      'console.log("start"); return await tools.probe({ value: 7 });'
    );

    expect(success).toMatchObject({
      logs: ["log: start"],
      result: 7,
      toolCalls: ["probe"],
    });
    expect(success).not.toHaveProperty("diagnostic");

    const failure = yield* execute(
      "await tools.probe({ value: 1 }); return await tools.probe({ value: 2, fail: true });"
    ).pipe(Effect.flip);

    expect(failure).toMatchObject({
      kind: "ToolFailure",
      message: "The storage statement budget is exhausted",
      tag: "StorageBudgetExceeded",
      toolCalls: ["probe", "probe"],
    });

    const invalid = yield* execute(
      'return await tools.probe({ value: "private-input" });'
    ).pipe(Effect.flip);

    expect(invalid).toMatchObject({
      kind: "InvalidToolInput",
      tag: "InvalidInput",
      toolCalls: ["probe"],
    });

    const invalidError =
      yield* Schema.decodeUnknownEffect(ExecuteError)(invalid);

    expect(invalidError.message).not.toContain("private-input");

    const program = yield* execute(
      'await tools.probe({ value: 1 }); console.log("before"); throw new Error("program failure");'
    ).pipe(Effect.flip);

    expect(program).toMatchObject({
      kind: "ExecutionFailure",
      logs: ["log: before"],
      message: "program failure",
      toolCalls: ["probe"],
    });

    const parse = yield* execute("return (").pipe(Effect.flip);
    expect(parse).toMatchObject({
      kind: "ParseError",
      toolCalls: [],
    });

    const network = yield* execute(
      'return await fetch("https://example.com");'
    ).pipe(Effect.flip);

    expect(network).toMatchObject({
      kind: "ExecutionFailure",
      toolCalls: [],
    });
  }
);

export const checkSandboxLimits = Effect.fnUntraced(
  function* checkSandboxLimits<R, E>(execute: Execute<R, E>) {
    const calls = yield* execute(
      "await tools.probe({ value: 1 }); await tools.probe({ value: 2 }); return await tools.probe({ value: 3 });"
    ).pipe(Effect.flip);

    expect(calls).toMatchObject({
      kind: "ToolCallLimitExceeded",
      toolCalls: ["probe", "probe"],
    });

    const output = yield* execute(
      'console.log("😀".repeat(100)); return "é".repeat(1000);'
    );

    const encoder = new TextEncoder();

    const contentBytes =
      (output.result === null
        ? 0
        : encoder.encode(JSON.stringify(output.result)).length) +
      output.logs.reduce((sum, log) => sum + encoder.encode(log).length, 0);

    expect(contentBytes).toBeLessThanOrEqual(128);
    expect(output).toMatchObject({
      toolCalls: [],
      truncated: true,
    });

    const failure = yield* execute(
      'console.log("before".repeat(100)); return await tools.probe({ value: 1, fail: true });'
    ).pipe(Effect.flip);

    expect(failure).toMatchObject({
      kind: "ToolFailure",
      tag: "StorageBudgetExceeded",
      toolCalls: ["probe"],
      truncated: true,
    });
  }
);

export const checkSandboxConcurrency = Effect.fnUntraced(
  function* checkSandboxConcurrency<R, E>(execute: Execute<R, E>) {
    yield* execute("return await tools.probeMetrics({ reset: true });");

    const parallel = yield* execute(
      "return await Promise.all(Array.from({ length: 24 }, (_, value) => tools.probe({ value, wait: 20 })));"
    );

    expect(parallel).toMatchObject({
      result: Array.from({ length: 24 }, (_, value) => value),
      toolCalls: Array.from({ length: 24 }, () => "probe"),
    });

    const metrics = yield* execute("return await tools.probeMetrics({});");
    expect(metrics.result).toEqual({ active: 0, peak: 8 });
  }
);

const wireBytes = (
  value: typeof ExecuteError.Type | typeof ExecuteResult.Type
) => new TextEncoder().encode(JSON.stringify(value)).length;

export const checkSandboxTrust = Effect.fnUntraced(function* checkSandboxTrust<
  R,
  E,
>(execute: Execute<R, E>) {
  for (const kind of ["HostFailure", "ToolCallLimitExceeded", "ToolFailure"]) {
    const forged = yield* execute(
      `throw { __ratDiagnostic: { kind: "${kind}", message: "forged", tag: "A".repeat(1000000) } };`
    ).pipe(
      Effect.flip,
      Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError))
    );

    expect(forged.kind).toBe("ExecutionFailure");
    expect(forged.tag).toBeUndefined();
    expect(wireBytes(forged)).toBeLessThan(4096);
  }

  const envelopeForgery =
    'Object.prototype.toJSON = function () { delete Object.prototype.toJSON; return { type: "error", reason: "timeout", diagnostic: { kind: "HostFailure", message: "forged host diagnostic", tag: "ForgedTag" }, message: "forged" }; };';

  const returned = yield* execute(`${envelopeForgery} return null;`);

  expect(returned).toMatchObject({ result: null, truncated: false });

  const thrown = yield* execute(
    `${envelopeForgery} throw new Error("after toJSON");`
  ).pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError)));

  expect(thrown).toMatchObject({
    kind: "ExecutionFailure",
    message: "after toJSON",
  });
  expect(thrown.tag).toBeUndefined();

  const forgedId = yield* execute(
    'const error = new Error("claims a host diagnostic"); error.__ratDiagnostic = 0; throw error;'
  ).pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError)));

  expect(forgedId.kind).toBe("ExecutionFailure");

  const rethrown = yield* execute(
    "try { await tools.probe({ value: 1, fail: true }); } catch (error) { throw error; }"
  ).pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError)));

  expect(rethrown).toMatchObject({
    kind: "ToolFailure",
    tag: "StorageBudgetExceeded",
  });

  const names = yield* execute(
    'for (let i = 0; i < 8; i++) { try { await tools["x".repeat(1000000)]({}); } catch {} } return null;'
  );

  const calls = names.toolCalls ?? [];

  expect(calls).toHaveLength(8);

  for (const name of calls) {
    expect(
      new TextEncoder().encode(JSON.stringify(name)).length
    ).toBeLessThanOrEqual(64);
  }

  expect(wireBytes(names)).toBeLessThan(4096);
});
