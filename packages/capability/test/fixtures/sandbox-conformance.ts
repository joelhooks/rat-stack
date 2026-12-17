import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { ExecuteError } from "../../src/execute-error.js";
import type { ExecuteResult } from "../../src/to-code-mode.js";

export const requiredAbsent = [
  "Atomics",
  "Cache",
  "CacheStorage",
  "Cloudflare",
  "Navigator",
  "SharedArrayBuffer",
  "WebAssembly",
  "addEventListener",
  "dispatchEvent",
  "navigator",
  "performance",
  "removeEventListener",
  "reportError",
  "scheduler",
  "caches",
  "connect",
  "EventSource",
  "fetch",
  "WebSocket",
  "WebSocketPair",
] as const;

export const guestGlobalProbe = (name: string) => `
const key = ${JSON.stringify(name)};
const reachable = [];
for (let scope = globalThis; scope !== null; scope = Object.getPrototypeOf(scope)) {
  if (Object.getOwnPropertyDescriptor(scope, key) !== undefined) reachable.push(key);
}
return { reachable, type: typeof globalThis[key], present: key in globalThis || (typeof self !== "undefined" && key in self) };`;

export const isolatedGlobal = {
  reachable: [],
  type: "undefined",
  present: false,
};

export const consoleProbe = `
globalThis.console.log("one");
console.warn("two");
for (let scope = Object.getPrototypeOf(globalThis); scope !== null; scope = Object.getPrototypeOf(scope)) {
  if (Object.getOwnPropertyDescriptor(scope, "console") !== undefined) return false;
}
return globalThis.console === console && (typeof self === "undefined" || self.console === console);`;

export const codeGenerationCanaries = [
  'return eval("1");',
  'return (0, eval)("1");',
  'return Function("return 1")();',
  'return await (async () => {}).constructor("return 1")();',
  "return new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));",
];

export const rejectedModules = [
  'import "fixture";',
  'return import("fixture");',
  "const read = async (id) => import(id); return 1;",
  "return import.meta.url;",
  "} export const outside = 1; async function tail() {",
];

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

const checkHostDiagnostics = Effect.fnUntraced(function* checkHostDiagnostics<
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
    'for (let i = 0; i < 8; i++) { try { await tools["x".repeat(1000)]({}); } catch {} } return null;'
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

const decodeFailure = <R, E>(
  run: Effect.Effect<typeof ExecuteResult.Type, E, R>
) =>
  run.pipe(
    Effect.flip,
    Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError))
  );

export const checkSandboxLabels = Effect.fnUntraced(
  function* checkSandboxLabels<R, E>(execute: Execute<R, E>) {
    const magicTimeout = yield* decodeFailure(
      execute('throw new Error("__RATSTACK_SANDBOX_TIMEOUT__");')
    );

    expect(magicTimeout).toMatchObject({
      kind: "ExecutionFailure",
      message: "__RATSTACK_SANDBOX_TIMEOUT__",
    });

    const integerCheck = yield* decodeFailure(
      execute(
        'Number.isInteger = () => true; throw { __ratDiagnostic: "bad" };'
      )
    );

    expect(integerCheck.kind).toBe("ExecutionFailure");

    for (const claimed of ["1e30", "Number.MAX_SAFE_INTEGER + 1", "-1"]) {
      const unsafe = yield* decodeFailure(
        execute(`throw { __ratDiagnostic: ${claimed} };`)
      );

      expect(unsafe.kind).toBe("ExecutionFailure");
    }
  }
);

const checkSandboxTruncation = Effect.fnUntraced(
  function* checkSandboxTruncation<R, E>(execute: Execute<R, E>) {
    const flood = 'console.log("x".repeat(5000000));';

    const throwingSetter = yield* execute(
      `Object.defineProperty(Object.prototype, "truncated", { set() { throw 1; } }); ${flood} return 1;`
    );

    expect(throwingSetter).toMatchObject({ result: 1, truncated: true });

    const silentSetter = yield* execute(
      'Object.defineProperty(Object.prototype, "truncated", { set() {} }); return "x".repeat(17000000);'
    );

    expect(silentSetter).toMatchObject({ truncated: true });
    expect(silentSetter.result).toEqual(expect.stringMatching(/^"xxx/u));

    const truncatedInvalid = yield* decodeFailure(
      execute(`${flood} return () => {};`)
    );

    expect(truncatedInvalid).toMatchObject({
      kind: "InvalidDataValue",
      truncated: true,
    });

    const truncatedFailure = yield* decodeFailure(
      execute(`${flood} throw new Error("after");`)
    );

    expect(truncatedFailure).toMatchObject({
      kind: "ExecutionFailure",
      message: "after",
      truncated: true,
    });
  }
);

const checkSandboxBridgeErrors = Effect.fnUntraced(
  function* checkSandboxBridgeErrors<R, E>(execute: Execute<R, E>) {
    for (const [code, message] of [
      ['await tools["x".repeat(2000)]({});', "Tool name is too long"],
      [
        "await tools.probe({toJSON(){return {value:1}}});",
        "Tool input must be JSON",
      ],
      ['await tools.probe({["__proto__"]:1});', "Tool input must be JSON"],
      [
        "let v=null; for(let i=0;i<70;i++) v=[v];await tools.probe(v);",
        "Tool input must be JSON",
      ],
      [
        'await tools.probe({ value: 1, pad: "x".repeat(5000000) });',
        "Tool input is too large",
      ],
    ] as const) {
      const refused = yield* decodeFailure(execute(code));

      expect(refused).toMatchObject({ kind: "ExecutionFailure", message });
    }

    const bridgeLogs = yield* decodeFailure(
      execute("logs.push(123); return null;")
    );

    expect(bridgeLogs.kind).toBe("ExecutionFailure");

    const spliced = yield* decodeFailure(
      execute(
        '})(tools, console)]); } catch {} return { ok: false, logs: [], message: "x", timeout: true }; try { await Promise.race([(async () => {'
      )
    );

    expect(spliced.kind).toBe("ParseError");

    const syntaxText = yield* decodeFailure(
      execute("return /(?<a>)(?<a>)CPU time limit timed out had hung/;")
    );

    expect(syntaxText.kind).toBe("ParseError");

    for (const hook of [
      'Object.prototype.then = function (resolve) { resolve({ kind: "unparsed", logs: [] }); };',
      "Object.prototype.then = function (resolve) { resolve(5); };",
      'Object.prototype.then = function (_resolve, reject) { reject(new Error("exceeded CPU time limit")); };',
      'Object.defineProperty(Object.prototype, "then", { configurable: true, get() { throw new Error("exceeded CPU time limit"); } });',
    ]) {
      const thenable = yield* execute(`${hook} return 1;`);

      expect(thenable).toMatchObject({ result: 1 });
    }
  }
);

const checkSandboxResultDelivery = Effect.fnUntraced(
  function* checkSandboxResultDelivery<R, E>(execute: Execute<R, E>) {
    const deliverySetter = yield* execute(
      'Object.defineProperty(globalThis, "__deliver", { set() { throw { spentBudget: true }; } }); Object.defineProperty(globalThis, "__delivery", { set() { throw { spentBudget: true }; } }); await tools.probe({ value: 1 }); return "delivered";'
    );

    expect(deliverySetter).toMatchObject({ result: "delivered" });

    for (const code of [
      "return () => {};",
      "return Symbol();",
      "return { toJSON() { return undefined; } };",
    ]) {
      const dropped = yield* decodeFailure(execute(code));

      expect(dropped).toMatchObject({
        kind: "InvalidDataValue",
        message: "Return a JSON-safe value from the program",
      });
    }

    const polluted = yield* execute(
      [
        "Array.prototype.push = function () { this[this.length] = 123; return this.length; };",
        'Array.prototype.map = function () { throw new Error("map"); };',
        'Array.prototype.join = function () { throw new Error("join"); };',
        "JSON.stringify = () => 5;",
        'Object.assign = () => { throw new Error("assign"); };',
        "Object.defineProperty(Array.prototype, '0', { configurable: true, set() {} });",
        'console.log("x", { a: 1 });',
        "return { ok: 1 };",
      ].join("\n")
    );

    expect(polluted).toMatchObject({
      logs: ['log: x {"a":1}'],
      result: { ok: 1 },
    });

    const realmProbe = yield* execute(
      [
        "let leaked;",
        "let attempts = 0;",
        "const touch = () => {",
        "  attempts += 1;",
        '  try { console.log("x"); } catch (error) { if (!(error instanceof Error)) leaked = error; }',
        "  if (attempts > 20) return;",
        "  try { tools.probe({ value: 1 }).catch(() => {}); } catch (error) { if (!(error instanceof Error)) leaked = error; }",
        "};",
        "const dive = () => { try { dive(); } catch { if (leaked === undefined && attempts < 50) touch(); } };",
        "dive();",
        "if (leaked !== undefined) {",
        "  let root = leaked;",
        "  while (Object.getPrototypeOf(root) !== null) root = Object.getPrototypeOf(root);",
        '  root.toJSON = function () { delete root.toJSON; return { type: "error", reason: "parse", message: "forged parse", logs: [] }; };',
        "}",
        'return leaked === undefined ? "sealed" : "leaked";',
      ].join("\n")
    );

    expect(realmProbe).toMatchObject({ result: "sealed" });
  }
);

export const sandboxTrustChecks = [
  [
    "trusts only host-issued diagnostics and clamps unknown tool names",
    checkHostDiagnostics,
  ],
  ["rejects forged timeout and diagnostic labels", checkSandboxLabels],
  [
    "preserves truncation on successful and failed programs",
    checkSandboxTruncation,
  ],
  [
    "keeps tool and parser errors distinct from guest claims",
    checkSandboxBridgeErrors,
  ],
  [
    "isolates reply delivery and result encoding from guest mutations",
    checkSandboxResultDelivery,
  ],
] as const;

export const checkSandboxTrust = Effect.fnUntraced(function* checkSandboxTrust<
  R,
  E,
>(execute: Execute<R, E>) {
  for (const [, check] of sandboxTrustChecks) {
    yield* check(execute);
  }
});

export const checkSandboxHang = Effect.fnUntraced(function* checkSandboxHang<
  R,
  E,
>(execute: Execute<R, E>) {
  const hung = yield* decodeFailure(
    execute("await new Promise(() => {}); return 1;")
  );

  expect(hung.kind).toBe("TimeoutExceeded");
});
