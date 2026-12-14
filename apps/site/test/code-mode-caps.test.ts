import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";
import { ExecuteError, ExecuteResult } from "@rat-stack/capability/code-mode";
import { InterestDirectory } from "@rat-stack/core/interest";
import { RuntimeContext } from "alchemy";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import type { ConfigError } from "effect/Config";
import type * as Scope from "effect/Scope";

import type { MischiefRouteOptions } from "../src/app.js";
import { feedbackAccess } from "../src/auth/feedback-access.js";
import type { FeedbackBackend } from "../src/auth/feedback-access.js";
import { legacyMcpSandbox } from "../src/legacy-mcp/durable-object.js";
import { legacyMcpRuntime } from "../src/legacy-mcp/runtime.js";
import type { RateLimitBindings } from "../src/rate-limits.js";
import { sandboxLimits } from "../src/sandbox-loader.js";
import { WorkerRpcRuntime } from "../src/sandbox-worker-loader.js";
import type {
  WorkerDispatcher,
  WorkerLoaderBinding,
} from "../src/sandbox-worker-loader.js";
import { makeMischief } from "../src/worker.js";
import {
  disposeFixtureAssets,
  fetchFixtureAsset,
} from "./generated-content.js";

const nodeRpcRuntime = Layer.succeed(WorkerRpcRuntime, {
  load: Effect.succeed({ RpcTarget: Object }),
});

const encoder = new TextEncoder();

const sizeOf = (value: Schema.Json | undefined): number =>
  encoder.encode(JSON.stringify(value) ?? "").length;

const SiteCaps = Schema.Struct({
  maxOutputBytes: Schema.Int,
  maxToolCalls: Schema.Int,
});

const caps = (() => {
  const { maxOutputBytes, maxToolCalls } =
    Schema.decodeUnknownSync(SiteCaps)(sandboxLimits);

  return { calls: maxToolCalls, output: maxOutputBytes };
})();

type GuestReply =
  | {
      readonly logs: readonly string[];
      readonly ok: true;
      readonly result: Schema.Json;
    }
  | {
      readonly diagnosticId?: number | undefined;
      readonly logs: readonly string[];
      readonly message: string;
      readonly ok: false;
    };

const scriptedReplies = new Map<string, GuestReply>();

const CALL_FLOOD = "/* call flood */";

// @effect-diagnostics-next-line asyncFunction:off -- the scripted guest stands in for the Worker Loader entrypoint, whose run method returns a Promise.
const floodCalls = async (
  dispatcher: WorkerDispatcher,
  remaining: number
): Promise<GuestReply> => {
  const outcome = await dispatcher.call("$codemode.search", { query: "read" });

  if (!outcome.ok) {
    return {
      diagnosticId: outcome.diagnosticId,
      logs: [],
      message: "refused",
      ok: false,
    };
  }

  return remaining <= 1
    ? { logs: [], ok: true, result: "finished" }
    : await floodCalls(dispatcher, remaining - 1);
};

const nonStringNames = new Map<string, Schema.Json>([
  ["/* array name */", []],
  ["/* nested array name */", ["x"]],
]);

// @effect-diagnostics-next-line asyncFunction:off -- the scripted guest stands in for the Worker Loader entrypoint, whose run method returns a Promise.
const callWithName = async (
  dispatcher: WorkerDispatcher,
  name: Schema.Json
): Promise<GuestReply> => {
  const outcome = await dispatcher.call(name, {});

  return outcome.ok
    ? { logs: [], ok: true, result: "called" }
    : {
        diagnosticId: outcome.diagnosticId,
        logs: [],
        message: "refused",
        ok: false,
      };
};

const scriptedGuest = (source: string, dispatcher: WorkerDispatcher) => {
  if (source.includes(CALL_FLOOD)) {
    return floodCalls(dispatcher, caps.calls * 4);
  }

  for (const [marker, name] of nonStringNames) {
    if (source.includes(marker)) {
      return callWithName(dispatcher, name);
    }
  }

  for (const [marker, reply] of scriptedReplies) {
    if (source.includes(marker)) {
      return Promise.resolve(reply);
    }
  }

  return Promise.resolve<GuestReply>({
    logs: [],
    message: "unscripted program",
    ok: false,
  });
};

const toWire = (reply: GuestReply) =>
  JSON.stringify(
    reply.ok
      ? {
          kind: "done",
          logs: reply.logs,
          result: JSON.stringify(reply.result),
        }
      : {
          diagnosticId: reply.diagnosticId,
          kind: "threw",
          logs: reply.logs,
          message: reply.message,
        }
  );

const scriptedLoader: WorkerLoaderBinding = {
  load: ({ modules }) => ({
    getEntrypoint: () => ({
      run: (dispatcher) =>
        scriptedGuest(modules["program.js"] ?? "", dispatcher).then(toWire),
    }),
  }),
};

const rateLimit = { limit: () => Promise.resolve({ success: true }) };

const rateLimitBindings: RateLimitBindings = {
  API_PER_IP: rateLimit,
  EXECUTE_GLOBAL: rateLimit,
  EXECUTE_PER_IP: rateLimit,
  INTEREST_PER_IP: rateLimit,
};

const workerEnvironment = {
  ...rateLimitBindings,
  ASSETS: { fetch: fetchFixtureAsset },
  CODE_SANDBOX: scriptedLoader,
};

const environmentLayer = Layer.succeed(
  Cloudflare.Workers.WorkerEnvironment,
  workerEnvironment
);

const runtimeServices = Layer.provideMerge(
  Cloudflare.Workers.RateLimitBinding,
  Layer.mergeAll(
    environmentLayer,
    ConfigProvider.layer(ConfigProvider.fromUnknown({}))
  )
);

const unavailableLegacyMcp = {
  forward: () => Effect.die(new Error("Unexpected legacy MCP request")),
} satisfies NonNullable<MischiefRouteOptions["legacyMcp"]>;

const refusedIdentity: FeedbackBackend = {
  inspectCredential: () => Effect.succeed({ state: "unauthenticated" }),
  inspectDevice: () => Effect.die(new Error("No device flow in this test")),
  issue: () => Effect.die(new Error("No device flow in this test")),
  request: Effect.die(new Error("No device flow in this test")),
  save: () => Effect.die(new Error("No feedback writes in this test")),
};

const feedbackOn = feedbackAccess(
  { fetch: Effect.die(new Error("No sign-in in this test")) },
  refusedIdentity
);

const requestRuntime = RuntimeContext.of({
  Type: "worker",
  env: {},
  // @effect-diagnostics-next-line effectFnOpportunity:off -- RuntimeContext.get is generic over the stored value; Effect.fn would erase it.
  get: <Value>() => Effect.succeed(Option.getOrUndefined(Option.none<Value>())),
  id: "code-mode-caps-test",
  set: Effect.fn("RuntimeContext.set")((id: string) => Effect.succeed(id)),
  telemetry: Layer.empty,
});

type InitializedMischief = Effect.Effect<
  { readonly fetch: Cloudflare.Workers.HttpEffect },
  ConfigError,
  Scope.Scope
>;

type Send = (request: Request) => Effect.Effect<Response>;

const mischiefSender = Effect.fnUntraced(function* mischiefSender(
  feedback: boolean
) {
  const erased: unknown = makeMischief(
    unavailableLegacyMcp,
    InterestDirectory.memory,
    undefined,
    undefined,
    feedback ? feedbackOn : undefined
  ).pipe(Effect.provide(runtimeServices));

  // SAFETY: runtimeServices provides the bindings Alchemy erases from the init effect type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runtimeServices provides the Worker init bindings.
  const worker = yield* erased as InitializedMischief;
  const handler = Cloudflare.Workers.makeRequestHandler(worker.fetch);

  const send: Send = (input) => {
    const response: unknown = handler({
      context: {},
      env: workerEnvironment,
      input,
      kind: "Cloudflare.Workers.WorkerEvent",
      type: "fetch",
    });

    // SAFETY: Alchemy's handler provides request services before casting its response effect to any.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- makeRequestHandler erases its response effect type.
    const typed = response as Effect.Effect<Response>;

    return typed.pipe(
      Effect.provideService(RuntimeContext, requestRuntime),
      Effect.provide(nodeRpcRuntime)
    );
  };

  return send;
});

const legacySender = Effect.fnUntraced(function* legacySender() {
  const forward = yield* legacyMcpRuntime(
    Layer.merge(
      legacyMcpSandbox(scriptedLoader).pipe(Layer.provide(environmentLayer)),
      nodeRpcRuntime
    )
  );

  const send: Send = forward;

  return send;
});

const withRuntime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = globalThis.__ALCHEMY_RUNTIME__;
      globalThis.__ALCHEMY_RUNTIME__ = true;

      return previous;
    }),
    () =>
      effect.pipe(
        Effect.ensuring(Effect.promise(disposeFixtureAssets)),
        Effect.scoped
      ),
    (previous) =>
      Effect.sync(() => {
        globalThis.__ALCHEMY_RUNTIME__ = previous;
      })
  );

const textOf = (response: Response) =>
  Effect.promise(response.text.bind(response));

const httpExecute = (send: Send, code: string) =>
  send(
    new Request("https://ratstack.sh/api/execute", {
      body: JSON.stringify({ code }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  ).pipe(
    Effect.flatMap((response) =>
      textOf(response).pipe(
        Effect.map((text) => ({ status: response.status, text }))
      )
    )
  );

const McpExecuteReply = Schema.Struct({
  result: Schema.Struct({
    content: Schema.Array(Schema.Struct({ text: Schema.String })),
    isError: Schema.optional(Schema.Boolean),
    structuredContent: Schema.optional(
      Schema.Struct({ result: Schema.Json, truncated: Schema.Boolean })
    ),
  }),
});

const modernMetadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "CapsTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const modernMcpExecute = (send: Send, code: string) =>
  send(
    new Request("https://ratstack.sh/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { _meta: modernMetadata, arguments: { code }, name: "execute" },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "execute",
      },
      method: "POST",
    })
  ).pipe(
    Effect.flatMap(textOf),
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(McpExecuteReply)))
  );

const legacyMcpExecute = Effect.fnUntraced(function* legacyMcpExecute(
  send: Send,
  code: string
) {
  const headers = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };

  const initialized = yield* send(
    new Request("https://ratstack.sh/mcp", {
      body: JSON.stringify({
        id: 0,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "CapsTest", version: "1" },
          protocolVersion: "2025-06-18",
        },
      }),
      headers,
      method: "POST",
    })
  );

  yield* textOf(initialized);

  const session = {
    ...headers,
    "mcp-protocol-version": "2025-06-18",
    "mcp-session-id": initialized.headers.get("mcp-session-id") ?? "",
  };

  yield* send(
    new Request("https://ratstack.sh/mcp", {
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
      headers: session,
      method: "POST",
    })
  ).pipe(Effect.flatMap(textOf));

  return yield* send(
    new Request("https://ratstack.sh/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: { code }, name: "execute" },
      }),
      headers: session,
      method: "POST",
    })
  ).pipe(
    Effect.flatMap(textOf),
    Effect.map((text) => text.slice(text.indexOf("{"))),
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(McpExecuteReply)))
  );
});

const OUTPUT_FLOOD = "/* output flood */";

scriptedReplies.set(OUTPUT_FLOOD, {
  logs: [],
  ok: true,
  result: "x".repeat(caps.output * 2),
});

const callLimitText = `limit of ${String(caps.calls)} tool calls`;

const expectMcpCaps = Effect.fnUntraced(function* expectMcpCaps<E>(
  execute: (code: string) => Effect.Effect<typeof McpExecuteReply.Type, E>
) {
  const calls = yield* execute(CALL_FLOOD);

  expect(calls.result.isError).toBe(true);
  expect(calls.result.content.map(({ text }) => text).join("\n")).toContain(
    callLimitText
  );

  const output = yield* execute(OUTPUT_FLOOD);

  expect(output.result.isError).not.toBe(true);
  expect(output.result.structuredContent?.truncated).toBe(true);
  expect(sizeOf(output.result.structuredContent?.result)).toBeLessThanOrEqual(
    caps.output
  );
});

it.effect.each([
  { feedback: false, surface: "feedback off" },
  { feedback: true, surface: "feedback on" },
])("makeMischief caps HTTP and MCP execute with $surface", ({ feedback }) =>
  withRuntime(
    Effect.gen(function* capsMischief() {
      const send = yield* mischiefSender(feedback);

      const calls = yield* httpExecute(send, CALL_FLOOD);

      expect(calls.status).toBe(422);

      const refused = yield* Schema.decodeEffect(
        Schema.fromJsonString(ExecuteError)
      )(calls.text);

      expect(refused.kind).toBe("ToolCallLimitExceeded");
      expect(refused.message).toContain(callLimitText);
      expect(refused.toolCalls).toHaveLength(caps.calls);

      const output = yield* httpExecute(send, OUTPUT_FLOOD);

      expect(output.status).toBe(200);
      expect(encoder.encode(output.text).length).toBeLessThanOrEqual(
        caps.output
      );
      expect(
        (yield* Schema.decodeEffect(Schema.fromJsonString(ExecuteResult))(
          output.text
        )).truncated
      ).toBe(true);

      yield* expectMcpCaps((code) => modernMcpExecute(send, code));
    })
  )
);

it.effect.each([...nonStringNames.keys()])(
  "a non-string tool name %s is refused as invalid input",
  (marker) =>
    withRuntime(
      Effect.gen(function* refusesName() {
        const send = yield* mischiefSender(false);
        const response = yield* httpExecute(send, marker);

        expect(response.status).toBe(422);
        expect(
          yield* Schema.decodeEffect(Schema.fromJsonString(ExecuteError))(
            response.text
          )
        ).toMatchObject({
          kind: "InvalidToolInput",
          message: "Tool name must be a string",
          tag: "InvalidInput",
          toolCalls: [],
        });
      })
    )
);

it.effect("the legacy MCP durable object caps execute", () =>
  withRuntime(
    Effect.gen(function* capsLegacyMcp() {
      const send = yield* legacySender();

      yield* expectMcpCaps((code) => legacyMcpExecute(send, code));
    })
  )
);

const meteredSize = (logs: readonly string[], result: Schema.Json) =>
  sizeOf({
    diagnostic: null,
    logs: [...logs],
    result,
    toolCalls: [],
    truncated: false,
  });

const padded = (
  unit: string,
  build: (text: string) => {
    readonly logs: readonly string[];
    readonly result: Schema.Json;
  },
  target: number
) => {
  const units = unit.repeat(512);
  const empty = build(units);

  const fill = "x".repeat(
    Math.max(0, target - meteredSize(empty.logs, empty.result))
  );

  return build(fill + units);
};

const payloads = [
  {
    build: (text: string) => ({ logs: [], result: text }),
    name: "ASCII result",
    unit: "x",
  },
  {
    build: (text: string) => ({ logs: [], result: text }),
    name: "two-byte result",
    unit: "é",
  },
  {
    build: (text: string) => ({ logs: [], result: text }),
    name: "four-byte result",
    unit: "😀",
  },
  {
    build: (text: string) => ({ logs: [], result: { nested: [text] } }),
    name: "object result",
    unit: "€",
  },
  {
    build: (text: string) => ({ logs: [text], result: null }),
    name: "log",
    unit: "é",
  },
  {
    build: (text: string) => ({ logs: [], result: text }),
    name: "escaped result",
    unit: "\u0000",
  },
  {
    build: (text: string) => ({ logs: [text], result: null }),
    name: "quoted log",
    unit: '"',
  },
] as const;

const boundaryCases = payloads.flatMap((payload) =>
  [-1, 0, 1].map((delta) => ({ ...payload, delta }))
);

it.effect.each(boundaryCases)(
  "$name at cap $delta stays whole under the cap and is cut maximally over it",
  ({ build, delta, name, unit }) =>
    withRuntime(
      Effect.gen(function* checksBoundary() {
        const marker = `/* boundary ${name} ${String(delta)} */`;
        const run = padded(unit, build, caps.output + delta);

        expect(meteredSize(run.logs, run.result)).toBe(caps.output + delta);

        scriptedReplies.set(marker, { ...run, ok: true });

        const send = yield* mischiefSender(false);
        const response = yield* httpExecute(send, marker);

        const body = yield* Schema.decodeEffect(
          Schema.fromJsonString(ExecuteResult)
        )(response.text);

        expect(encoder.encode(response.text).length).toBeLessThanOrEqual(
          caps.output
        );

        if (delta <= 0) {
          expect(body.truncated).toBe(false);
          expect(body.result).toStrictEqual(run.result);
          expect(body.logs).toStrictEqual(run.logs);

          return;
        }

        expect(body.truncated).toBe(true);

        const whole = run.logs[0] ?? JSON.stringify(run.result);

        const kept = yield* Schema.decodeUnknownEffect(Schema.String)(
          body.logs[0] ?? body.result
        );

        expect(whole.startsWith(kept)).toBe(true);
        expect(meteredSize(body.logs, body.result)).toBeGreaterThan(
          caps.output - 7
        );
      })
    )
);
