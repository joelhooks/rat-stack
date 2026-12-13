import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { layerSubprocess } from "@rat-stack/capability";
import { ExecuteError, ExecuteResult } from "@rat-stack/capability/code-mode";
import { sandboxRunner } from "@rat-stack/capability/sandbox";
import { Effect, Layer, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as HttpRouter from "effect/http/HttpRouter";

import { mischiefRoutes } from "../src/app.js";
import { sandboxLimits } from "../src/sandbox-loader.js";
import { FileAssets } from "./generated-content.js";

const encoder = new TextEncoder();

const jsonBytes = (value: Schema.Json | undefined): number =>
  encoder.encode(JSON.stringify(value) ?? "").length;

const SiteCaps = Schema.Struct({
  maxOutputBytes: Schema.Int,
  maxToolCalls: Schema.Int,
});

const siteCaps = () => {
  const { maxOutputBytes, maxToolCalls } =
    Schema.decodeUnknownSync(SiteCaps)(sandboxLimits);

  return { calls: maxToolCalls, output: maxOutputBytes };
};

const mcpMetadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "CapsTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const McpExecuteResponse = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
      isError: Schema.optional(Schema.Boolean),
      structuredContent: Schema.optional(
        Schema.Struct({ result: Schema.Json, truncated: Schema.Boolean })
      ),
    }),
  })
);

it.effect.prop(
  "site output cap truncates exactly the results that encode past it",
  {
    delta: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: -64 }))
    ),
  },
  ({ delta }) =>
    Effect.gen(function* boundsAroundCap() {
      const caps = siteCaps();
      const value = "x".repeat(caps.output - 2 + delta);

      const run = yield* sandboxRunner(
        () => Effect.succeed({ logs: [], result: value }),
        sandboxLimits
      )("", () => Effect.succeed({ ok: true, value: null }));

      const result = yield* Schema.decodeUnknownEffect(Schema.Json)(run.result);

      expect(run.truncated).toBe(jsonBytes(value) > caps.output);
      expect(jsonBytes(result)).toBeLessThanOrEqual(caps.output);
    }),
  { arbitrary: { runs: 24 } }
);

it.effect(
  "HTTP and MCP execute enforce the site's output and tool-call caps",
  () =>
    Effect.gen(function* enforcesSiteCaps() {
      const caps = siteCaps();

      const sandbox = Layer.merge(
        FileAssets,
        layerSubprocess({
          maxOutputBytes: caps.output,
          maxToolCalls: caps.calls,
          timeout: "10 seconds",
        }).pipe(Layer.provide(NodeServices.layer))
      );

      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            mischiefRoutes().pipe(Layer.provide(sandbox)),
            { disableLogger: true }
          )
        ),
        ({ dispose }) => Effect.promise(dispose)
      );

      const post = (
        path: string,
        body: Schema.Json,
        headers: Readonly<Record<string, string>> = {}
      ) =>
        Effect.promise(
          handler.bind(
            undefined,
            new Request(`https://ratstack.sh${path}`, {
              body: JSON.stringify(body),
              headers: { "content-type": "application/json", ...headers },
              method: "POST",
            }),
            undefined
          )
        ).pipe(
          Effect.flatMap((response) =>
            Effect.promise(response.text.bind(response)).pipe(
              Effect.map((text) => ({ status: response.status, text }))
            )
          )
        );

      const tooManyCalls = `for (let i = 0; i < ${String(caps.calls * 2)}; i++) { await tools.$codemode.search({ query: "read" }); } return "finished";`;

      const tooMuchOutput = `return "x".repeat(${String(caps.output * 2)});`;

      const calls = yield* post("/api/execute", { code: tooManyCalls });

      expect(calls.status).toBe(422);

      const refused = yield* Schema.decodeEffect(
        Schema.fromJsonString(ExecuteError)
      )(calls.text);

      expect(refused.kind).toBe("ToolCallLimitExceeded");
      expect(refused.message).toContain(
        `limit of ${String(caps.calls)} tool calls`
      );
      expect(refused.toolCalls).toHaveLength(caps.calls);

      const output = yield* post("/api/execute", { code: tooMuchOutput });

      expect(output.status).toBe(200);

      const cut = yield* Schema.decodeEffect(
        Schema.fromJsonString(ExecuteResult)
      )(output.text);

      expect(cut.truncated).toBe(true);
      expect(jsonBytes(cut.result)).toBeLessThanOrEqual(caps.output);

      const small = yield* post("/api/execute", {
        code: 'return "x".repeat(1000);',
      }).pipe(
        Effect.flatMap(({ text }) =>
          Schema.decodeEffect(Schema.fromJsonString(ExecuteResult))(text)
        )
      );

      expect(small).toMatchObject({
        result: "x".repeat(1000),
        truncated: false,
      });

      const mcp = (code: string) =>
        post(
          "/mcp",
          {
            id: 1,
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: mcpMetadata,
              arguments: { code },
              name: "execute",
            },
          },
          {
            accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "execute",
          }
        ).pipe(
          Effect.flatMap(({ text }) =>
            Schema.decodeEffect(McpExecuteResponse)(text)
          )
        );

      const mcpCalls = yield* mcp(tooManyCalls);

      expect(mcpCalls.result.isError).toBe(true);
      expect(
        mcpCalls.result.content.map(({ text }) => text).join("\n")
      ).toContain(`limit of ${String(caps.calls)} tool calls`);

      const mcpOutput = yield* mcp(tooMuchOutput);

      expect(mcpOutput.result.isError).not.toBe(true);
      expect(mcpOutput.result.structuredContent?.truncated).toBe(true);
      expect(
        jsonBytes(mcpOutput.result.structuredContent?.result)
      ).toBeLessThanOrEqual(caps.output);
    }).pipe(Effect.scoped)
);
