// oxlint-disable-next-line typescript/triple-slash-reference -- The Worker runtime module has no Node-resolvable declaration of its own.
/// <reference path="./cloudflare-workers.d.ts" />

import {
  Sandbox,
  SandboxError,
  sandboxRunner,
  invokeFailure,
  diagnosticLedger,
} from "@rat-stack/capability/sandbox";
import type {
  Invoke,
  SandboxDiagnostic,
  SandboxRun,
  SandboxLimits,
  WireOutcome,
} from "@rat-stack/capability/sandbox";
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
  readonly run: (dispatcher: WorkerDispatcher) => Promise<GuestOutcomeWire>;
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

const timeoutMessage = "__RATSTACK_SANDBOX_TIMEOUT__";

const GuestOutcome = Schema.Union([
  Schema.Struct({
    logs: Schema.Array(Schema.String),
    ok: Schema.Literal(true),
    result: Schema.Unknown,
  }),
  Schema.Struct({
    diagnosticId: Schema.optional(Schema.Int),
    logs: Schema.Array(Schema.String),
    message: Schema.String,
    ok: Schema.Literal(false),
    timeout: Schema.Boolean,
  }),
]);

type GuestOutcomeWire = typeof GuestOutcome.Encoded;

const decodeGuestOutcome = Schema.decodeUnknownEffect(GuestOutcome);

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
    ledger: ReturnType<typeof diagnosticLedger>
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

            const json = decodeCallInput(input);

            if (Option.isNone(json)) {
              return this.#ledger.issue(
                invokeFailure("InvalidInput", "Tool input must be JSON")
              );
            }

            try {
              const fiber = await runPromise(
                Effect.forkIn(
                  semaphore.withPermit(this.#invoke(name.value, json.value)),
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

const moduleSource = (
  code: string,
  timeoutMs: number,
  names: readonly string[]
): string => `
import { WorkerEntrypoint } from "cloudflare:workers";

const isInteger = Number.isInteger;

export default class CodeExecutor extends WorkerEntrypoint {
  async run(dispatcher) {
    const logs = [];
    const render = (part) => {
      if (typeof part === "string") return part;
      try { return JSON.stringify(part); } catch { return String(part); }
    };
    const capture = (level) => (...parts) =>
      logs.push(level + ": " + parts.map(render).join(" "));
    const console = {
      debug: capture("debug"), error: capture("error"),
      info: capture("info"), log: capture("log"), warn: capture("warn")
    };
    const names = ${JSON.stringify(names)};
    const tools = new Proxy(Object.create(null), {
      ownKeys: () => names,
      getOwnPropertyDescriptor: (_target, name) =>
        names.includes(name) ? { configurable: true, enumerable: true } : undefined,
      get: (_target, name) => name === "$codemode"
        ? Object.freeze({ search: (input) => tools["$codemode.search"](input) })
        : async (input = {}) => {
        const outcome = await dispatcher.call(String(name), input);
        if (outcome.ok) return outcome.value;
        const error = new Error(outcome.error?.message ?? "capability failed");
        Object.assign(error, outcome.error);
        Object.assign(error, { __ratDiagnostic: outcome.diagnosticId });
        throw error;
      }
    });

    try {
      const value = await Promise.race([
        (async (tools, console) => { ${code} })(tools, console),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("${timeoutMessage}")), ${timeoutMs}
        ))
      ]);
      const result = JSON.parse(JSON.stringify(value === undefined ? null : value));
      return { ok: true, result, logs };
    } catch (cause) {
      let message = "The program failed";
      try { message = cause instanceof Error ? cause.message : String(cause); } catch {}
      let claimed;
      try { claimed = cause?.__ratDiagnostic; } catch {}
      return {
        ok: false,
        diagnosticId: isInteger(claimed) ? claimed : undefined,
        message,
        logs,
        timeout: message === "${timeoutMessage}"
      };
    }
  }
}
`;

export const layerWorkerLoader = (
  loader: WorkerLoaderBinding,
  options: WorkerLoaderSandboxOptions = {}
): Layer.Layer<Sandbox> => {
  const timeout = Duration.fromInputUnsafe(options.timeout ?? "10 seconds");
  const timeoutMs = Duration.toMillis(timeout);
  const compatibilityDate = options.compatibilityDate ?? "2026-05-28";

  const run = (code: string, invoke: Invoke, names: readonly string[] = []) => {
    const ledger = diagnosticLedger();

    const execute = Effect.acquireUseRelease(
      Effect.try({
        catch: (cause) =>
          sandboxError(
            "exited",
            `Unable to start Dynamic Worker: ${messageOf(cause)}`
          ),
        try: () =>
          loader.load({
            compatibilityDate,
            globalOutbound: null,
            limits: {
              cpuMs: options.cpuMs ?? Math.max(10, Math.ceil(timeoutMs / 4)),
              subRequests: options.subRequests ?? 5,
            },
            mainModule: "executor.js",
            modules: { "executor.js": moduleSource(code, timeoutMs, names) },
          }),
      }),
      (worker) =>
        Effect.acquireUseRelease(
          Effect.try({
            catch: (cause) =>
              sandboxError(
                "exited",
                `Unable to open Dynamic Worker entrypoint: ${messageOf(cause)}`
              ),
            try: () => worker.getEntrypoint(),
          }),
          (entrypoint) =>
            makeRpcDispatcher(invoke, ledger).pipe(
              Effect.flatMap((dispatcher) =>
                Effect.tryPromise({
                  catch: (cause) => {
                    const message = messageOf(cause);

                    return sandboxError(
                      /CPU time limit|timed out/iu.test(message)
                        ? "timeout"
                        : "exited",
                      message,
                      [],
                      /SyntaxError|Unexpected token|Unexpected end/iu.test(
                        message
                      )
                        ? {
                            kind: "ParseError",
                            message:
                              "The program has invalid JavaScript syntax",
                          }
                        : undefined
                    );
                  },
                  try: () => entrypoint.run(dispatcher),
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
                if (outcome.ok) {
                  return Effect.succeed<SandboxRun>({
                    logs: outcome.logs,
                    result: outcome.result,
                  });
                }

                return Effect.fail(
                  sandboxError(
                    outcome.timeout ? "timeout" : "threw",
                    outcome.timeout
                      ? `The program did not finish within ${Duration.format(timeout)}`
                      : outcome.message,
                    outcome.logs,
                    ledger.resolve(outcome.diagnosticId)
                  )
                );
              })
            ),
          disposeQuietly
        ),
      disposeQuietly
    );

    return execute.pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs + 1000),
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
