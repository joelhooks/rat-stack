// oxlint-disable-next-line typescript/triple-slash-reference -- The Worker runtime module has no Node-resolvable declaration of its own.
/// <reference path="./cloudflare-workers.d.ts" />

import {
  Sandbox,
  SandboxError,
  sandboxRunner,
  invokeFailure,
  diagnosticLedger,
  forbiddenGuestGlobals,
  guestPaths,
} from "@rat-stack/capability/sandbox";
import type {
  Invoke,
  InvokeOutcome,
  SandboxDiagnostic,
  SandboxRun,
  SandboxLimits,
  WireOutcome,
} from "@rat-stack/capability/sandbox";
import { checkProgram } from "@rat-stack/capability/sandbox-program";
import {
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";

import { StubDisposeFailed } from "./stub-dispose-failed.js";

interface ReleasableStub {
  readonly [Symbol.dispose]?: () => void;
}

export interface WorkerDispatcher {
  readonly call: (
    name: Schema.Json,
    input: Schema.Json
  ) => Promise<WireOutcome>;
}

export interface DynamicWorkerEntrypoint extends ReleasableStub {
  readonly run: (
    dispatcher: WorkerDispatcher,
    input: Schema.Json
  ) => Promise<string>;
}

export interface DynamicWorker extends ReleasableStub {
  readonly getEntrypoint: () => DynamicWorkerEntrypoint;
}

export interface WorkerLoaderBinding {
  readonly load: (code: {
    readonly compatibilityDate: string;
    readonly globalOutbound: null;
    readonly limits: {
      readonly cpuMs: number;
      readonly subRequests: number;
    };
    readonly mainModule: string;
    readonly modules: Readonly<Record<string, string>>;
  }) => DynamicWorker;
}

export interface WorkerLoaderSandboxOptions extends SandboxLimits {
  readonly compatibilityDate?: string | undefined;
  readonly cpuMs?: number | undefined;
  readonly subRequests?: number | undefined;
  readonly timeout?: Duration.Input | undefined;
}

const GuestOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("setupFailed") }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    logs: Schema.Array(Schema.String),
    result: Schema.optional(Schema.fromJsonString(Schema.Unknown)),
    resultPrefix: Schema.optional(Schema.String),
    truncated: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    diagnosticId: Schema.optional(Schema.Int),
    kind: Schema.Literal("threw"),
    logs: Schema.Array(Schema.String),
    message: Schema.String,
    truncated: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("unparsed"),
    logs: Schema.Array(Schema.String),
    truncated: Schema.optional(Schema.Boolean),
  }),
]);

const LOG_CEILING = 4_000_000;

const RESULT_CEILING = 16_000_000;

const finishedRun = (
  outcome: Extract<typeof GuestOutcome.Type, { readonly kind: "done" }>
): SandboxRun =>
  outcome.resultPrefix === undefined
    ? {
        logs: outcome.logs,
        result: outcome.result,
        truncated: outcome.truncated === true,
      }
    : {
        logs: outcome.logs,
        result: null,
        resultPrefix: outcome.resultPrefix,
        truncated: true,
      };

const parseDiagnostic = {
  kind: "ParseError",
  message: "The program has invalid JavaScript syntax",
} as const;

const syntaxFailure = /SyntaxError|Unexpected token|Unexpected end/u;

const runtimeTimeout = /CPU time limit|exceeded CPU|timed out|had hung/iu;

const decodeGuestOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GuestOutcome)
);

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const sandboxError = (
  reason: SandboxError["reason"],
  message: string,
  logs: readonly string[] = [],
  diagnostic?: typeof SandboxDiagnostic.Type
) =>
  new SandboxError({
    diagnostic,
    logs,
    message,
    reason,
  });

const disposeQuietly = (stub: ReleasableStub): Effect.Effect<void> =>
  Effect.try({
    catch: (cause) => new StubDisposeFailed({ cause }),
    try: () => stub[Symbol.dispose]?.(),
  }).pipe(Effect.ignore);

const decodeCallInput = Schema.decodeUnknownOption(Schema.Json);

const decodeCallName = Schema.decodeUnknownOption(Schema.String);

export interface WorkerRpcRuntimeService {
  readonly load: Effect.Effect<
    { readonly RpcTarget: new () => object },
    SandboxError
  >;
}

export const WorkerRpcRuntime = Context.Reference<WorkerRpcRuntimeService>(
  "@rat-stack/site/WorkerRpcRuntime",
  {
    defaultValue: () => ({
      load: Effect.tryPromise({
        catch: (error) =>
          sandboxError(
            "protocol",
            `Unable to load the Cloudflare RPC runtime: ${messageOf(error)}`
          ),
        try: () => import("cloudflare:workers"),
      }),
    }),
  }
);

const makeRpcDispatcher = Effect.fn("makeRpcDispatcher")(
  function* makeRpcDispatcher(
    invoke: Invoke,
    ledger: ReturnType<typeof diagnosticLedger>,
    maxToolCalls: number | undefined
  ) {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context();
    const runPromise = Effect.runPromiseWith(context);
    const semaphore = yield* Semaphore.make(8);

    const rpcRuntime = yield* WorkerRpcRuntime;

    return yield* rpcRuntime.load.pipe(
      Effect.map(({ RpcTarget }) => {
        class InvokeDispatcher extends RpcTarget {
          readonly #invoke = invoke;

          readonly #ledger = ledger;

          #admitted = 0;

          // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the input comes straight from the guest over RPC, and decodeCallInput parses it here, inside the permit.
          #admit(name: string, input: unknown): Effect.Effect<InvokeOutcome> {
            if (maxToolCalls !== undefined && this.#admitted >= maxToolCalls) {
              return this.#invoke(name, null);
            }

            const json = decodeCallInput(input);

            if (Option.isNone(json)) {
              return Effect.succeed(
                invokeFailure("InvalidInput", "Tool input must be JSON")
              );
            }

            this.#admitted += 1;

            return this.#invoke(name, json.value);
          }

          // @effect-diagnostics-next-line asyncFunction:off -- Cloudflare RPC requires a Promise-returning method at this boundary. This is the sandbox's way out, so `input` arrives untrusted and is parsed as JSON before any capability sees it.
          async call(
            // oxlint-disable-next-line anti-slop/no-unknown-parameters -- guest code can call the dispatcher directly, so the name arrives untrusted and decodeCallName parses it.
            untrustedName: unknown,
            // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the sandbox RPC boundary hands over untrusted input, which decodeCallInput parses as JSON.
            input: unknown
          ): Promise<WireOutcome> {
            const name = decodeCallName(untrustedName);

            if (Option.isNone(name)) {
              return this.#ledger.issue(
                invokeFailure("InvalidInput", "Tool name must be a string")
              );
            }

            try {
              const fiber = await runPromise(
                Effect.forkIn(
                  semaphore.withPermit(
                    Effect.suspend(() => this.#admit(name.value, input))
                  ),
                  scope
                )
              );

              return this.#ledger.issue(await runPromise(Fiber.join(fiber)));
            } catch {
              return this.#ledger.issue(
                invokeFailure("HostDefect", "Capability execution failed")
              );
            }
          }
        }

        return new InvokeDispatcher();
      })
    );
  }
);

const markerSource = `
let began = false;
export const beginProgram = () => { began = true; };
export const programBegan = () => began;
`;

const programSource = (code: string): string =>
  `import { beginProgram as __ratstackBegin } from "./marker.js";
__ratstackBegin();
export default async function (tools, console, input) {
${code}
}
`;

const executorSource = (
  names: readonly string[],
  caps: {
    readonly logs: number;
    readonly result: number;
  }
): string => `
import { WorkerEntrypoint } from "cloudflare:workers";
import { programBegan } from "./marker.js";

const stringify = JSON.stringify;
const parse = JSON.parse;
const ContextError = Error;
const ContextString = String;
const ContextProxy = Proxy;
const assign = Object.assign;
const create = Object.create;
const freeze = Object.freeze;
const defineProperty = Object.defineProperty;
const setPrototypeOf = Object.setPrototypeOf;
const getPrototypeOf = Object.getPrototypeOf;
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const deleteProperty = Reflect.deleteProperty;
const isSafeInteger = Number.isSafeInteger;
const includes = Function.prototype.call.bind(Array.prototype.includes);
const sliceText = Function.prototype.call.bind(String.prototype.slice);
const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const names = ${JSON.stringify(names)};
const forbidden = ${JSON.stringify(forbiddenGuestGlobals)};
const logCap = ${String(caps.logs)};
const resultCap = ${String(caps.result)};
const inputCap = 262144;
const nameCap = 1024;
const messageCap = 100000;
let entered = false;
let truncated = false;
let logChars = 0;

const render = (part) => {
  if (typeof part === "string") return part;
  try {
    const text = stringify(part);
    return typeof text === "string" ? text : "";
  } catch {}
  try { return ContextString(part); } catch { return ""; }
};

const emptyLogs = () => setPrototypeOf([], null);

const cut = (text, end) => {
  let stop = end;
  if (stop > 0 && stop < text.length) {
    const code = charCodeAt(text, stop - 1);
    if (code >= 0xd800 && code <= 0xdbff) stop -= 1;
  }
  return sliceText(text, 0, stop);
};

const failure = (cause, logs) => {
  let message = "The program failed";
  try {
    if (cause instanceof ContextError) {
      const text = cause.message;
      if (typeof text === "string") message = text;
    } else {
      message = ContextString(cause);
    }
  } catch {}
  if (typeof message !== "string") message = "The program failed";
  if (message.length > messageCap) message = cut(message, messageCap);
  let claimed;
  try { claimed = cause?.__ratDiagnostic; } catch {}
  return isSafeInteger(claimed) && claimed >= 0
    ? { __proto__: null, kind: "threw", logs, message, diagnosticId: claimed }
    : { __proto__: null, kind: "threw", logs, message };
};

const seal = (outcome) => {
  if (truncated) outcome.truncated = true;
  try {
    const text = stringify(outcome);
    if (typeof text === "string") return text;
  } catch {}
  outcome.logs = emptyLogs();
  outcome.truncated = true;
  try {
    const text = stringify(outcome);
    if (typeof text === "string") return text;
  } catch {}
  return stringify({ __proto__: null, kind: "threw", logs: emptyLogs(), message: "The program output was too large to return", truncated: true });
};

const prepareGuest = (capturedConsole) => {
  for (let scope = globalThis; scope !== null; scope = getPrototypeOf(scope)) {
    for (const name of forbidden) {
      if (!deleteProperty(scope, name)) return false;
    }
  }
  for (let scope = globalThis; scope !== null; scope = getPrototypeOf(scope)) {
    if (!deleteProperty(scope, "console")) return false;
  }
  for (let scope = globalThis; scope !== null; scope = getPrototypeOf(scope)) {
    if (getOwnPropertyDescriptor(scope, "console") !== undefined) return false;
    for (const name of forbidden) {
      if (getOwnPropertyDescriptor(scope, name) !== undefined) return false;
    }
  }
  for (const name of forbidden) {
    if (name in globalThis || typeof globalThis[name] !== "undefined") return false;
  }
  if ("console" in globalThis || typeof globalThis.console !== "undefined") return false;
  defineProperty(globalThis, "console", { __proto__: null, value: capturedConsole, writable: false, configurable: false });
  return globalThis.console === capturedConsole;
};

export default class CodeExecutor extends WorkerEntrypoint {
  async run(dispatcher, data) {
    if (entered) return seal({ __proto__: null, kind: "threw", logs: emptyLogs(), message: "The executor already ran" });
    entered = true;
    const logs = emptyLogs();
    const append = (text) => {
      defineProperty(logs, logs.length, { __proto__: null, configurable: true, enumerable: true, value: text, writable: true });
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
        append(text);
      } catch {
        truncated = true;
      }
    };
    const console = freeze({
      __proto__: null,
      debug: capture("debug"), error: capture("error"),
      info: capture("info"), log: capture("log"), warn: capture("warn")
    });
    try {
      if (!prepareGuest(console)) return seal({ __proto__: null, kind: "setupFailed" });
    } catch {
      return seal({ __proto__: null, kind: "setupFailed" });
    }
    ${guestPaths}
    let paths;
    const tools = new ContextProxy(create(null), {
      __proto__: null,
      ownKeys: () => names,
      getOwnPropertyDescriptor: (_target, name) =>
        includes(names, name) ? { __proto__: null, configurable: true, enumerable: true } : undefined,
      get: (_target, name) => {
        if (typeof name !== "string") return undefined;
        if (paths?.[name] !== undefined) return paths[name];
        if (name === "$codemode") return freeze({ search: (input) => tools["$codemode.search"](input) });
        return async (input = {}) => {
          if (name.length > nameCap) throw new ContextError("Tool name is too long");
          const encoded = encodeCall(input);
          if (typeof encoded !== "string") throw new ContextError("Tool input must be JSON");
          if (encoded.length > inputCap) throw new ContextError("Tool input is too large");
          const outcome = await dispatcher.call(name, parse(encoded));
          if (outcome.ok) return outcome.value;
          const error = new ContextError(outcome.error?.message ?? "capability failed");
          assign(error, outcome.error);
          assign(error, { __ratDiagnostic: outcome.diagnosticId });
          throw error;
        };
      }
    });

    paths = bindPaths(names, tools);
    let program;
    try {
      program = (await import("./program.js")).default;
    } catch (cause) {
      return seal(programBegan() ? failure(cause, logs) : { __proto__: null, kind: "unparsed", logs: emptyLogs() });
    }
    let value;
    try { value = await program(tools, console, data); } catch (cause) { return seal(failure(cause, logs)); }
    let encoded;
    try { encoded = stringify(value === undefined ? null : value); } catch (cause) { return seal(failure(cause, logs)); }
    if (typeof encoded !== "string") return seal({ __proto__: null, kind: "done", logs });
    if (encoded.length > resultCap && encoded !== "null") {
      truncated = true;
      return seal({ __proto__: null, kind: "done", logs, resultPrefix: cut(encoded, resultCap) });
    }
    return seal({ __proto__: null, kind: "done", logs, result: encoded });
  }
}
`;

const rejectionOf = (cause: unknown, timeout: Duration.Duration) => {
  const message = messageOf(cause);

  if (syntaxFailure.test(message)) {
    return sandboxError("exited", message, [], parseDiagnostic);
  }

  return runtimeTimeout.test(message)
    ? sandboxError(
        "timeout",
        `The program did not finish within ${Duration.format(timeout)}`
      )
    : sandboxError("exited", message);
};

const capsFor = (limits: SandboxLimits) => ({
  logs: Math.min(LOG_CEILING, limits.maxOutputBytes ?? LOG_CEILING),
  result: Math.min(RESULT_CEILING, limits.maxOutputBytes ?? RESULT_CEILING),
});

export const layerWorkerLoader = (
  loader: WorkerLoaderBinding,
  options: WorkerLoaderSandboxOptions = {}
): Layer.Layer<Sandbox> => {
  const timeout = Duration.fromInputUnsafe(options.timeout ?? "10 seconds");
  const timeoutMs = Duration.toMillis(timeout);

  const compatibilityDate = options.compatibilityDate ?? "2026-05-28";

  const run = (
    code: string,
    invoke: Invoke,
    names: readonly string[],
    limits: SandboxLimits,
    data: Schema.Json
  ) => {
    const ledger = diagnosticLedger();

    const execute = (body: string) =>
      Effect.acquireUseRelease(
        Effect.try({
          catch: (cause) => rejectionOf(cause, timeout),
          try: () =>
            loader.load({
              compatibilityDate,
              globalOutbound: null,
              limits: {
                cpuMs: options.cpuMs ?? Math.max(10, Math.ceil(timeoutMs / 4)),
                subRequests: options.subRequests ?? 5,
              },
              mainModule: "executor.js",
              modules: {
                "executor.js": executorSource(names, capsFor(limits)),
                "marker.js": markerSource,
                "program.js": programSource(body),
              },
            }),
        }),
        (worker) =>
          Effect.acquireUseRelease(
            Effect.try({
              catch: (cause) => rejectionOf(cause, timeout),
              try: () => worker.getEntrypoint(),
            }),
            (entrypoint) =>
              makeRpcDispatcher(invoke, ledger, limits.maxToolCalls).pipe(
                Effect.flatMap((dispatcher) =>
                  Effect.tryPromise({
                    catch: (cause) => rejectionOf(cause, timeout),
                    try: () => entrypoint.run(dispatcher, data),
                  })
                ),
                Effect.flatMap((outcome) =>
                  decodeGuestOutcome(outcome).pipe(
                    // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Oxlint mistakes this Effect handler for a Promise callback.
                    Effect.mapError((error) =>
                      sandboxError(
                        "protocol",
                        `Unreadable Dynamic Worker response: ${error.message}`
                      )
                    )
                  )
                ),
                Effect.flatMap((outcome) => {
                  if (outcome.kind === "done") {
                    return Effect.succeed(finishedRun(outcome));
                  }

                  if (outcome.kind === "setupFailed") {
                    const message =
                      "The sandbox refused to start. The guest globals could not be isolated. Fix: review the runtime globals and update `sandbox-worker-loader.ts` before retrying.";

                    return Effect.fail(
                      sandboxError("protocol", message, [], {
                        kind: "HostFailure",
                        tag: "SandboxSetup",
                        message,
                      })
                    );
                  }

                  if (outcome.kind === "unparsed") {
                    return Effect.fail(
                      sandboxError(
                        "exited",
                        parseDiagnostic.message,
                        [],
                        parseDiagnostic
                      )
                    );
                  }

                  return Effect.fail(
                    new SandboxError({
                      diagnostic: ledger.resolve(outcome.diagnosticId),
                      logs: outcome.logs,
                      message: outcome.message,
                      reason: "threw",
                      truncated: outcome.truncated === true,
                    })
                  );
                })
              ),
            disposeQuietly
          ),
        disposeQuietly
      );

    return checkProgram(code, limits.maxCodeBytes).pipe(
      Effect.flatMap(execute),
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            sandboxError(
              "timeout",
              `The program did not finish within ${Duration.format(timeout)}`
            )
          ),
      }),
      Effect.scoped
    );
  };

  return Layer.succeed(Sandbox, { run: sandboxRunner(run, options) });
};
