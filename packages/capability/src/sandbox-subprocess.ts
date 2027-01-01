import { Duration, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import type { Cause } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { SandboxError } from "./sandbox-error.js";
import { forbiddenGuestGlobals } from "./sandbox-guest-globals.js";
import { guestPaths } from "./sandbox-paths.js";
import { Sandbox, diagnosticLedger, sandboxRunner } from "./sandbox-service.js";
import type {
  Invoke,
  InvokeOutcome,
  SandboxRun,
  SandboxLimits,
  WireOutcome,
} from "./sandbox-service.js";

export const RUNNER_SOURCE = String.raw`
import { createInterface } from "node:readline";
import { types } from "node:util";
import { createContext, Script } from "node:vm";
const stringify = JSON.stringify;
const parse = JSON.parse;
const isInteger = Number.isInteger;
const isSafeInteger = Number.isSafeInteger;
const assign = Object.assign;
const createRecord = Object.create;
const ownDescriptor = Object.getOwnPropertyDescriptor;
const isProxy = types.isProxy;
const now = performance.now.bind(performance);
const exit = process.exit.bind(process);
const wire = (fields) => assign(createRecord(null), fields);
const logs = Object.setPrototypeOf([], null);
const parentPid = process.ppid;
const exitIfOrphaned = () => {
  if (process.ppid === 1 || process.ppid !== parentPid) exit(1);
};
exitIfOrphaned();
setInterval(exitIfOrphaned, 250).unref();
process.stdin.on("end", () => exit(1));
process.stdin.on("close", () => exit(1));
process.on("unhandledRejection", () => {});
const evaluationCap = 1000;
const watchdogAllowance = 10;
const logCeiling = 4000000;
const resultCeiling = 16000000;
let hostLogCap = logCeiling;
let deadline;
let expiresAt = 0;
let logChars = 0;
let truncated = false;
const encode = (message) => {
  try {
    return stringify(message);
  } catch {
    message.logs = [];
    message.truncated = true;
    return stringify(message);
  }
};
const send = (message) => new Promise((resolve, reject) => {
  process.stdout.write(encode(message) + "\n", (error) => {
    if (error) reject(error);
    else resolve();
  });
});
const context = createContext(createRecord(null), {
  codeGeneration: { strings: false, wasm: false },
  microtaskMode: "afterEvaluate",
});
let finished = false;
const finish = (fields) => {
  if (finished) return;
  finished = true;
  const message = wire(fields);
  message.logs = logs;
  if (truncated) message.truncated = true;
  send(message).then(
    () => exit(0),
    () => exit(1)
  );
};
class TimedRunFailure {
  constructor(timedOut, message) {
    this.timedOut = timedOut;
    this.message = message;
    Object.freeze(this);
  }
}
const carriesWatchdogCode = (error) => {
  try {
    if (typeof error !== "object" || error === null || isProxy(error)) return false;
    const code = ownDescriptor(error, "code");
    return code !== undefined && code.value === "ERR_SCRIPT_EXECUTION_TIMEOUT";
  } catch {
    return false;
  }
};
const bridgeFactory = () => {
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const ContextError = Error;
  const ContextString = String;
  const ContextPromise = Promise;
  const ContextProxy = Proxy;
  const assign = Object.assign;
  const create = Object.create;
  const freeze = Object.freeze;
  const defineProperty = Object.defineProperty;
  const isSafeInteger = Number.isSafeInteger;
  const min = Math.min;
  const includes = Function.prototype.call.bind(Array.prototype.includes);
  const sliceText = Function.prototype.call.bind(String.prototype.slice);
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  const cut = (text, end) => {
    let stop = end;
    if (stop > 0 && stop < text.length) {
      const code = charCodeAt(text, stop - 1);
      if (code >= 0xd800 && code <= 0xdbff) stop -= 1;
    }
    return sliceText(text, 0, stop);
  };
  const line = (fields) => assign(create(null), fields);
  const logCeiling = 4000000;
  const resultCeiling = 16000000;
  const outboxCap = 32000000;
  const inputCap = 262144;
  const nameCap = 1024;
  const messageCap = 100000;
  let logCap = logCeiling;
  let resultCap = resultCeiling;
  let outbox = "";
  let terminal = "";
  let logChars = 0;
  let truncated = false;
  const emit = (fields) => {
    const text = stringify(line(fields)) + "\n";
    if (outbox.length + text.length > outboxCap) return false;
    outbox += text;
    return true;
  };
  const drain = () => {
    const text = outbox;
    outbox = "";
    return text;
  };
  const conclude = (fields) => {
    if (terminal !== "") return;
    try {
      const record = line(fields);
      if (truncated) record.truncated = true;
      terminal = stringify(record);
    } catch {
      const fallback = line({ type: "error", message: "The program failed" });
      if (truncated) fallback.truncated = true;
      terminal = stringify(fallback);
    }
  };
  const takeTerminal = () => terminal;
  const takeTruncated = () => truncated;
  const pending = create(null);
  let nextId = 1;
  ${guestPaths}
  let paths;
  let data;
  let names = [];
  let configured = false;
  const configure = (encoded, outputCap) => {
    if (configured) return;
    configured = true;
    names = parse(encoded);
    data = parse(globalThis.__programData);
    delete globalThis.__programData;
    paths = bindPaths(names, tools);
    logCap = min(logCeiling, outputCap);
    resultCap = min(resultCeiling, outputCap);
  };
  const tools = new ContextProxy(create(null), line({
    ownKeys: () => names,
    getOwnPropertyDescriptor: (_target, name) => includes(names, name) ? line({ configurable: true, enumerable: true }) : undefined,
    get: (_target, name) => {
      if (typeof name !== "string") return undefined;
      if (paths?.[name] !== undefined) return paths[name];
      if (name === "$codemode") return freeze({ search: (input) => tools["$codemode.search"](input) });
      return (input) => new ContextPromise((resolve, reject) => {
        if (name.length > nameCap) throw new ContextError("Tool name is too long");
        const encoded = encodeCall(input === undefined ? {} : input);
        if (typeof encoded !== "string") throw new ContextError("Tool input must be JSON");
        if (encoded.length > inputCap) throw new ContextError("Tool input is too large");
        const id = nextId++;
        if (!emit({ type: "call", id, name, input: encoded })) throw new ContextError("The program sent too much output at once");
        pending[id] = line({ resolve, reject });
      });
    },
  }));
  const render = (part) => {
    if (typeof part === "string") return part;
    try {
      const text = stringify(part);
      return typeof text === "string" ? text : "";
    } catch {}
    try { return ContextString(part); } catch { return ""; }
  };
  const capture = (level) => (...parts) => {
    try {
      if (logChars >= logCap) {
        truncated = true;
        return;
      }
      let text = level + ": ";
      for (let index = 0; index < parts.length && logChars + text.length <= logCap; index++) {
        text += (index === 0 ? "" : " ") + render(parts[index]);
      }
      if (logChars + text.length > logCap) {
        text = cut(text, logCap - logChars);
        truncated = true;
      }
      logChars += text.length;
      if (!emit({ type: "log", text })) truncated = true;
    } catch {
      truncated = true;
    }
  };
  const console = freeze({ debug: capture("debug"), error: capture("error"), info: capture("info"), log: capture("log"), warn: capture("warn") });
  const forbidden = ${JSON.stringify(forbiddenGuestGlobals)};
  for (let scope = globalThis; scope !== null; scope = Object.getPrototypeOf(scope)) {
    for (const key of [...forbidden, "console"]) {
      if (!Reflect.deleteProperty(scope, key) || Object.hasOwn(scope, key)) {
        throw new ContextError("The sandbox refused to start. Guest globals remained accessible. Fix: review \`forbiddenGuestGlobals\` before retrying.");
      }
    }
  }
  defineProperty(globalThis, "console", { __proto__: null, value: console, writable: false, configurable: false });
  const deliver = (id, encoded) => {
    const waiter = pending[id];
    delete pending[id];
    if (waiter === undefined) return;
    const message = parse(encoded);
    if (message.ok) waiter.resolve(message.value);
    else {
      const error = new ContextError((message.error && message.error.message) || "capability failed");
      assign(error, message.error);
      assign(error, { __ratDiagnostic: message.diagnosticId });
      waiter.reject(error);
    }
  };
  const fail = (error) => {
    let message = "The program failed";
    let claimed;
    try {
      if (error instanceof ContextError) {
        const text = error.message;
        if (typeof text === "string") message = text;
      } else {
        message = ContextString(error);
      }
    } catch {}
    try { claimed = error?.__ratDiagnostic; } catch {}
    if (typeof message !== "string") message = "The program failed";
    if (message.length > messageCap) message = cut(message, messageCap);
    conclude({ type: "error", message, diagnosticId: isSafeInteger(claimed) && claimed >= 0 ? claimed : undefined });
  };
  const execute = async (program) => {
    try {
      let result;
      try { result = await program(tools, console, data); } catch (error) { fail(error); return; }
      let encoded;
      try { encoded = stringify(result === undefined ? null : result); } catch (error) { fail(error); return; }
      if (typeof encoded !== "string") {
        conclude({ type: "done" });
        return;
      }
      if (encoded.length > resultCap && encoded !== "null") {
        truncated = true;
        conclude({ type: "done", resultPrefix: cut(encoded, resultCap) });
        return;
      }
      conclude({ type: "done", result: encoded });
    } catch {
      conclude({ type: "error", message: "The program failed" });
    }
  };
  let started = false;
  const start = (program) => {
    if (started) return;
    started = true;
    execute(program);
  };
  defineProperty(globalThis, "__ratstack", {
    configurable: false,
    enumerable: false,
    value: freeze(line({ configure, deliver, start })),
    writable: false,
  });
  return freeze(line({ drain, takeTerminal, takeTruncated }));
};
const bridge = new Script("(" + bridgeFactory.toString() + ")()").runInContext(context, { timeout: evaluationCap });
const drain = bridge.drain;
const takeTerminal = bridge.takeTerminal;
const takeTruncated = bridge.takeTruncated;
const accept = (text, complete) => {
  if (finished) return;
  let message;
  try { message = parse(text); } catch { return; }
  if (message === null || typeof message !== "object") return;
  if (message.type === "log") {
    if (typeof message.text !== "string") return;
    if (logChars + message.text.length > hostLogCap) {
      truncated = true;
      return;
    }
    logChars += message.text.length;
    logs[logs.length] = message.text;
    return;
  }
  if (message.type === "call") {
    if (!isInteger(message.id) || typeof message.name !== "string" || typeof message.input !== "string") return;
    send(wire({ type: "call", id: message.id, name: message.name, input: message.input })).catch(() => exit(1));
    return;
  }
  if (!complete) return;
  if (message.truncated === true) truncated = true;
  if (message.type === "done") {
    finish(typeof message.resultPrefix === "string"
      ? { type: "done", resultPrefix: message.resultPrefix }
      : { type: "done", result: typeof message.result === "string" ? message.result : undefined });
    return;
  }
  if (message.type === "error") {
    finish({
      type: "error",
      reason: "threw",
      diagnosticId: isSafeInteger(message.diagnosticId) && message.diagnosticId >= 0 ? message.diagnosticId : undefined,
      message: typeof message.message === "string" ? message.message : "The program failed",
    });
  }
};
const flush = (complete) => {
  try { if (takeTruncated() === true) truncated = true; } catch {}
  let text = "";
  try { text = drain(); } catch { return; }
  if (typeof text !== "string") return;
  let from = 0;
  while (from < text.length && !finished) {
    let to = text.indexOf("\n", from);
    if (to === -1) to = text.length;
    accept(text.slice(from, to), complete);
    from = to + 1;
  }
  if (!complete) return;
  let last = "";
  try { last = takeTerminal(); } catch { return; }
  if (typeof last === "string" && last !== "") accept(last, true);
};
const runTimed = (script) => {
  const remaining = expiresAt - now();
  if (remaining <= 1) return new TimedRunFailure(true);
  const budget = Math.ceil(Math.min(evaluationCap, remaining));
  const started = now();
  let failure;
  try {
    script.runInContext(context, { timeout: budget });
  } catch (error) {
    const elapsed = now() - started;
    const watchdogFired = carriesWatchdogCode(error);
    failure = new TimedRunFailure(
      watchdogFired && elapsed + watchdogAllowance >= budget,
      watchdogFired
        ? "The program failed. Node reported a timeout after " + elapsed.toFixed(3) + " ms of a " + budget + " ms budget"
        : "The program failed"
    );
  }
  flush(failure === undefined);
  return failure;
};
const settle = (failure) => {
  if (!(failure instanceof TimedRunFailure)) return;
  finish(failure.timedOut
    ? { type: "error", reason: "timeout", message: "The program exceeded its execution timeout" }
    : { type: "error", reason: "threw", message: failure.message });
};
const rl = createInterface({ input: process.stdin });
rl.on("close", () => exit(1));
process.stdin.on("error", () => exit(1));
process.stdout.on("error", () => exit(1));
rl.on("line", (text) => {
  if (text.trim() === "") return;
  let message;
  try { message = parse(text); } catch { return; }
  if (message.type === "result") {
    if (finished || !isInteger(message.id)) return;
    settle(runTimed(new Script("__ratstack.deliver(" + String(message.id) + ", " + stringify(text) + ")")));
    return;
  }
  if (message.type !== "run") return;
  if (deadline !== undefined) return;
  const timeoutMillis = Math.max(1, Math.floor(Math.min(message.timeoutMillis, 2147483647)));
  expiresAt = now() + timeoutMillis;
  deadline = setTimeout(() => {
    finish({ type: "error", reason: "timeout", message: "The program exceeded its execution timeout" });
    setTimeout(() => exit(1), 1000).unref();
  }, timeoutMillis);
  let program;
  try {
    program = new Script("__ratstack.start(async function (tools, console, input) {\n'use strict';\n" + message.code + "\n})", { filename: "program.js" });
  } catch {
    finish({ type: "error", reason: "parse", message: "The program has invalid JavaScript syntax" });
    return;
  }
  const outputCap = isSafeInteger(message.outputCap) && message.outputCap >= 0 ? message.outputCap : resultCeiling;
  hostLogCap = Math.min(logCeiling, outputCap);
  context.__programData = stringify(message.input ?? null);
  const configured = runTimed(new Script("__ratstack.configure(" + stringify(stringify(message.names)) + ", " + String(outputCap) + ")"));
  if (configured !== undefined) {
    if (configured.timedOut) settle(configured);
    else finish({ type: "error", reason: "threw", message: "The sandbox could not configure the program" });
    return;
  }
  settle(runTimed(program));
});
`;

const ChildMessage = Schema.Union([
  Schema.Struct({
    id: Schema.Finite,
    input: Schema.fromJsonString(Schema.Json),
    name: Schema.String,
    type: Schema.Literal("call"),
  }),
  Schema.Struct({
    logs: Schema.Array(Schema.String),
    result: Schema.optionalKey(Schema.fromJsonString(Schema.Unknown)),
    resultPrefix: Schema.optionalKey(Schema.String),
    truncated: Schema.optionalKey(Schema.Boolean),
    type: Schema.Literal("done"),
  }),
  Schema.Struct({
    diagnosticId: Schema.optionalKey(Schema.Int),
    logs: Schema.Array(Schema.String),
    message: Schema.String,
    reason: Schema.Literals(["parse", "threw", "timeout"]),
    truncated: Schema.optionalKey(Schema.Boolean),
    type: Schema.Literal("error"),
  }),
]);

const finishedRun = (
  message: Extract<typeof ChildMessage.Type, { readonly type: "done" }>
): SandboxRun =>
  message.resultPrefix === undefined
    ? {
        logs: message.logs,
        result: message.result,
        truncated: message.truncated === true,
      }
    : {
        logs: message.logs,
        result: null,
        resultPrefix: message.resultPrefix,
        truncated: true,
      };

const parseDiagnostic = {
  kind: "ParseError",
  message: "The program has invalid JavaScript syntax",
} as const;

const decodeChildMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ChildMessage)
);

type HostMessage =
  | {
      readonly code: string;
      readonly names: readonly string[];
      readonly input: Schema.Json;
      readonly outputCap: number | undefined;
      readonly timeoutMillis: number;
      readonly type: "run";
    }
  | ({ readonly id: number; readonly type: "result" } & WireOutcome);

const encoder = new TextEncoder();

const isSandboxError = Schema.is(SandboxError);

export interface SubprocessOptions extends SandboxLimits {
  readonly timeout?: Duration.Input | undefined;
  readonly nodePath?: string | undefined;
}

// @effect-diagnostics-next-line effectFnOpportunity:off -- A module-level Effect.fn call is not tree-shakeable, and the published ratstack bundle must drop this module.
const makeSubprocess = (options?: SubprocessOptions) =>
  Effect.gen(function* makeSubprocessSandbox() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const timeout = Duration.fromInputUnsafe(options?.timeout ?? "10 seconds");
    const nodePath = options?.nodePath ?? process.execPath;

    const command = ChildProcess.make(
      nodePath,
      [
        "--permission",
        "--disallow-code-generation-from-strings",
        "--input-type=module",
        "-e",
        RUNNER_SOURCE,
      ],
      {
        detached: true,
        env: {},
        extendEnv: false,
        forceKillAfter: "250 millis",
        killSignal: "SIGTERM",
      }
    );

    const run = Effect.fn("Sandbox.run")(function* run(
      code: string,
      invoke: Invoke,
      names: readonly string[],
      limits: SandboxLimits,
      data: Schema.Json
    ) {
      const runtime = import("./sandbox-program.js");

      const { checkProgram } = yield* Effect.promise(
        runtime.finally.bind(runtime, undefined)
      );

      const body = yield* checkProgram(code, limits.maxCodeBytes);

      const handle = yield* spawner.spawn(command).pipe(
        Effect.mapError(
          (error) =>
            new SandboxError({
              logs: [],
              message: error.message,
              reason: "exited",
            })
        )
      );

      const ledger = diagnosticLedger();

      const outbox = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      yield* Stream.fromQueue(outbox).pipe(
        Stream.run(handle.stdin),
        Effect.ignore,
        Effect.forkScoped
      );

      const send = (message: HostMessage) =>
        Queue.offer(outbox, encoder.encode(`${JSON.stringify(message)}\n`));

      yield* send({
        code: body,
        input: data,
        names,
        outputCap: limits.maxOutputBytes,
        timeoutMillis: Duration.toMillis(timeout),
        type: "run",
      });

      const outcome = yield* Stream.decodeText(handle.stdout).pipe(
        Stream.splitLines,
        Stream.filter((line) => line.trim() !== ""),
        Stream.mapEffect(
          (line) =>
            decodeChildMessage(line).pipe(
              Effect.mapError(
                (error) =>
                  new SandboxError({
                    logs: [],
                    message: `Unreadable sandbox message: ${error.message}`,
                    reason: "protocol",
                  })
              ),
              Effect.flatMap((message) => {
                if (message.type === "call") {
                  return invoke(message.name, message.input).pipe(
                    Effect.flatMap((result: InvokeOutcome) =>
                      send({
                        id: message.id,
                        type: "result",
                        ...ledger.issue(result),
                      })
                    ),
                    Effect.andThen(Effect.succeedNone)
                  );
                }

                return Effect.succeedSome<SandboxRun | SandboxError>(
                  message.type === "done"
                    ? finishedRun(message)
                    : new SandboxError({
                        diagnostic:
                          message.reason === "parse"
                            ? parseDiagnostic
                            : ledger.resolve(message.diagnosticId),
                        logs: message.logs,
                        message: message.message,
                        reason:
                          message.reason === "timeout" ? "timeout" : "threw",
                        truncated: message.truncated === true,
                      })
                );
              })
            ),
          { concurrency: 8 }
        ),
        Stream.filter(Option.isSome),
        Stream.map((option) => option.value),
        Stream.runHead,
        Effect.mapError((error) =>
          isSandboxError(error)
            ? error
            : new SandboxError({
                logs: [],
                message: error.message,
                reason: "exited",
              })
        )
      );

      if (Option.isNone(outcome)) {
        return yield* new SandboxError({
          logs: [],
          message: "The sandbox exited before finishing the program",
          reason: "exited",
        });
      }

      if (isSandboxError(outcome.value)) {
        return yield* outcome.value;
      }

      return outcome.value;
    }, Effect.scoped);

    return {
      run: sandboxRunner(
        (code, invoke, names, limits, data) =>
          run(code, invoke, names, limits, data).pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  new SandboxError({
                    logs: [],
                    message: `The program did not finish within ${Duration.format(timeout)}`,
                    reason: "timeout",
                  })
                ),
            })
          ),
        options
      ),
    } as const;
  });

export const layerSubprocess = (
  options?: SubprocessOptions
): Layer.Layer<Sandbox, never, ChildProcessSpawner.ChildProcessSpawner> =>
  Layer.effect(Sandbox, makeSubprocess(options));
