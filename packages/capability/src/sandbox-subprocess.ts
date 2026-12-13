import { Duration, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import type { Cause } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { SandboxError } from "./sandbox-error.js";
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
const evaluationCap = 1000;
let deadline;
let expiresAt = 0;
const evaluationBudget = () => Math.max(1, Math.ceil(Math.min(evaluationCap, expiresAt - now())));
const send = (message) => new Promise((resolve, reject) => {
  process.stdout.write(stringify(message) + "\n", (error) => {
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
  send(message).then(
    () => exit(0),
    () => exit(1)
  );
};
class TimedRunFailure {
  constructor(timedOut) {
    this.timedOut = timedOut;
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
  const isInteger = Number.isInteger;
  const line = (fields) => assign(create(null), fields);
  let outbox = "";
  const emit = (fields) => {
    outbox += stringify(line(fields)) + "\n";
  };
  const drain = () => {
    const text = outbox;
    outbox = "";
    return text;
  };
  const pending = create(null);
  let nextId = 1;
  let names = [];
  let configured = false;
  const configure = (encoded) => {
    if (configured) return;
    configured = true;
    names = parse(encoded);
  };
  const tools = new ContextProxy(create(null), line({
    ownKeys: () => names,
    getOwnPropertyDescriptor: (_target, name) => names.includes(name) ? { configurable: true, enumerable: true } : undefined,
    get: (_target, name) => {
      if (typeof name !== "string") return undefined;
      if (name === "$codemode") return freeze({ search: (input) => tools["$codemode.search"](input) });
      return (input) => new ContextPromise((resolve, reject) => {
        const encoded = stringify(input === undefined ? {} : input);
        if (typeof encoded !== "string") throw new ContextError("Tool input must be JSON");
        const id = nextId++;
        pending[id] = line({ resolve, reject });
        emit({ type: "call", id, name, input: encoded });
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
    let text = "";
    for (let index = 0; index < parts.length; index++) {
      text += (index === 0 ? "" : " ") + render(parts[index]);
    }
    emit({ type: "log", text: level + ": " + text });
  };
  const console = freeze({ debug: capture("debug"), error: capture("error"), info: capture("info"), log: capture("log"), warn: capture("warn") });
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
    emit({ type: "error", message, diagnosticId: isInteger(claimed) ? claimed : undefined });
  };
  const execute = async (program) => {
    let result;
    try { result = await program(tools, console); } catch (error) { fail(error); return; }
    let encoded;
    try { encoded = stringify(result === undefined ? null : result); } catch (error) { fail(error); return; }
    emit({ type: "done", result: typeof encoded === "string" ? encoded : undefined });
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
  return freeze(line({ drain }));
};
const drain = new Script("(" + bridgeFactory.toString() + ")()").runInContext(context, { timeout: evaluationCap }).drain;
const accept = (text) => {
  let message;
  try { message = parse(text); } catch { return; }
  if (message === null || typeof message !== "object") return;
  if (message.type === "log") {
    if (typeof message.text === "string") logs[logs.length] = message.text;
    return;
  }
  if (message.type === "call") {
    if (!isInteger(message.id) || typeof message.name !== "string" || typeof message.input !== "string") return;
    send(wire({ type: "call", id: message.id, name: message.name, input: message.input })).catch(() => exit(1));
    return;
  }
  if (message.type === "done") {
    finish({ type: "done", result: typeof message.result === "string" ? message.result : undefined });
    return;
  }
  if (message.type === "error") {
    finish({
      type: "error",
      reason: "threw",
      diagnosticId: isInteger(message.diagnosticId) ? message.diagnosticId : undefined,
      message: typeof message.message === "string" ? message.message : "The program failed",
    });
  }
};
const flush = () => {
  let text = "";
  try { text = drain(); } catch { return; }
  if (typeof text !== "string") return;
  let from = 0;
  while (from < text.length) {
    let to = text.indexOf("\n", from);
    if (to === -1) to = text.length;
    accept(text.slice(from, to));
    from = to + 1;
  }
};
const runTimed = (script) => {
  const budget = evaluationBudget();
  const started = now();
  try {
    script.runInContext(context, { timeout: budget });
    return undefined;
  } catch (error) {
    const elapsed = now() - started;
    return new TimedRunFailure(elapsed + Math.min(1, budget / 2) >= budget && carriesWatchdogCode(error));
  } finally {
    flush();
  }
};
const settle = (failure) => {
  if (!(failure instanceof TimedRunFailure)) return;
  finish(failure.timedOut
    ? { type: "error", reason: "timeout", message: "The program exceeded its execution timeout" }
    : { type: "error", reason: "threw", message: "The program failed" });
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
    program = new Script("__ratstack.start(async function (tools, console) {\n" + message.code + "\n})", { filename: "program.js" });
  } catch {
    finish({ type: "error", reason: "parse", message: "The program has invalid JavaScript syntax" });
    return;
  }
  const configured = runTimed(new Script("__ratstack.configure(" + stringify(stringify(message.names)) + ")"));
  if (configured !== undefined) {
    finish({ type: "error", reason: "threw", message: "The sandbox could not configure the program" });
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
    type: Schema.Literal("done"),
  }),
  Schema.Struct({
    diagnosticId: Schema.optionalKey(Schema.Int),
    logs: Schema.Array(Schema.String),
    message: Schema.String,
    reason: Schema.Literals(["parse", "threw", "timeout"]),
    type: Schema.Literal("error"),
  }),
]);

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
      names: readonly string[]
    ) {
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
        code,
        names,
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
                    ? { logs: message.logs, result: message.result }
                    : new SandboxError({
                        diagnostic:
                          message.reason === "parse"
                            ? parseDiagnostic
                            : ledger.resolve(message.diagnosticId),
                        logs: message.logs,
                        message: message.message,
                        reason:
                          message.reason === "timeout" ? "timeout" : "threw",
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
        (code, invoke, names) =>
          run(code, invoke, names).pipe(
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
