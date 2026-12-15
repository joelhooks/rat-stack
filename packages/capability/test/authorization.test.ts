import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { McpServer } from "effect/ai";
import { CliOutput, Command } from "effect/cli";
import { Etag, HttpPlatform } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { RpcTest } from "effect/rpc";
import { TestConsole } from "effect/testing";

import {
  Approval,
  ApprovalDenied,
  AuthorizationDenied,
  Authorize,
  defineContract,
  implement,
  invokerFor,
  layerSubprocess,
  toCatalog,
  toCodeMode,
  toCommand,
  toHttpApi,
  toRpc,
  toToolkit,
} from "../src/index.js";
import { makeMcpClient, serverLayer } from "./mcp-harness.js";

const input = { text: "post" };

const authorization = { action: "write-post", policyClass: "invoke" } as const;

const postContract = defineContract("post", {
  authorization,
  description: "Post to a channel",
  failure: Schema.Never,
  input: Schema.Struct({ text: Schema.String }),
  needsApproval: true,
  output: Schema.Struct({ text: Schema.String }),
});

it.effect(
  "checks the decoded input before prompting or constructing the handler",
  () =>
    Effect.gen(function* ordered() {
      const calls: string[] = [];

      const post = implement(postContract, (value) => {
        calls.push("handler");

        return Effect.succeed(value);
      });

      const approval = Layer.succeed(
        Approval,
        Approval.of({
          approve: Effect.fnUntraced(function* approve() {
            calls.push("approve");

            return yield* Effect.void;
          }),
        })
      );

      const run = post.handler(input).pipe(Effect.provide(approval));

      for (const layer of [Authorize.denyAll, Authorize.failClosedUnknown]) {
        const failure = yield* run.pipe(Effect.provide(layer), Effect.flip);
        expect(failure).toBeInstanceOf(AuthorizationDenied);
        expect(calls).toEqual([]);
      }

      const output = yield* run.pipe(
        Effect.provideService(Authorize, {
          authorize: (request) =>
            Effect.sync(() => {
              expect(request).toEqual({
                ...authorization,
                capabilityName: "post",
                surface: "session",
                input,
              });
              calls.push("authorize");
            }),
        })
      );

      expect(output).toEqual(input);
      expect(calls).toEqual(["authorize", "approve", "handler"]);
      expect(toCatalog([post]).capabilities[0]?.authorization).toEqual(
        authorization
      );
    })
);

it.effect(
  "a session-only action cannot be reached through generic code mode dispatch",
  () =>
    Effect.gen(function* reachability() {
      const restricted = implement(
        defineContract("restricted", {
          authorization: {
            action: "policy-admin",
            policyClass: "policy-admin",
            surfaces: ["session"],
          },
          description: "Change an organization policy",
          failure: Schema.Never,
          input: Schema.Struct({}),
          output: Schema.String,
        }),
        () => Effect.succeed("changed")
      );

      expect(yield* restricted.handler({})).toBe("changed");

      const invoke = yield* invokerFor([restricted]);
      expect(yield* invoke("restricted", {})).toMatchObject({
        ok: false,
        error: { verdict: "forbidden" },
      });
    }).pipe(Effect.provide(Authorize.allowAll))
);

const services = Layer.mergeAll(
  Etag.layerWeak,
  HttpPlatform.layer,
  TestConsole.layer,
  CliOutput.layer(CliOutput.defaultFormatter({ colors: false }))
).pipe(Layer.provideMerge(NodeServices.layer));

it.effect(
  "HTTP distinguishes approval refusal from forbidden authorization at 403",
  () =>
    Effect.gen(function* approvalFailure() {
      const post = implement(postContract, () =>
        Effect.die("Unexpected handler execution")
      );

      const http = toHttpApi("ApprovalAfterAuthorization", [post]);

      const handlers = http.layer.pipe(
        Layer.provide(Layer.merge(Authorize.allowAll, Approval.denyAll))
      );

      const client = yield* HttpApiTest.groups(http.api, ["capabilities"]).pipe(
        Effect.provide(handlers)
      );

      const failure = yield* client.capabilities
        .post({ payload: input })
        .pipe(Effect.flip);

      expect(failure).toBeInstanceOf(ApprovalDenied);
    }).pipe(Effect.provide(services))
);

const sandbox = layerSubprocess().pipe(Layer.provide(NodeServices.layer));

const decisions = [
  ["allow", 200],
  ["unauthenticated", 401],
  ["forbidden", 403],
  ["unknown-fail-closed", 503],
] as const;

for (const [decision, status] of decisions) {
  it.effect(
    `all projections enforce ${decision} before approval and execution`,
    () =>
      Effect.gen(function* compareSurfaces() {
        const surfaces: string[] = [];
        let prompts = 0;
        let runs = 0;

        const post = implement(postContract, (value) =>
          Effect.sync(() => {
            runs += 1;

            return value;
          })
        );

        const gates = Layer.merge(
          Layer.succeed(
            Approval,
            Approval.of({
              approve: Effect.fnUntraced(function* approve() {
                prompts += 1;

                return yield* Effect.void;
              }),
            })
          ),
          Layer.succeed(
            Authorize,
            Authorize.of({
              authorize: Effect.fnUntraced(function* decide(request) {
                surfaces.push(request.surface);
                expect(request.input).toEqual(input);

                if (decision !== "allow") {
                  return yield* new AuthorizationDenied({
                    capabilityName: "private-name",
                    reason: "private-reason",
                    verdict: decision,
                  });
                }

                return yield* Effect.void;
              }),
            })
          )
        );

        const expected =
          decision === "allow"
            ? input
            : yield* Schema.encodeEffect(AuthorizationDenied)(
                AuthorizationDenied.refusal("post", decision)
              );

        const http = toHttpApi("Authorization", [post]);
        const responses = http.openApi().paths["/post"]?.post?.responses;
        expect(Object.keys(responses ?? {})).toEqual(
          expect.arrayContaining(["401", "403", "503"])
        );

        const client = yield* HttpApiTest.groups(http.api, [
          "capabilities",
        ]).pipe(Effect.provide(http.layer.pipe(Layer.provide(gates))));

        const response = yield* client.capabilities.post({
          payload: input,
          responseMode: "response-only",
        });

        expect(response.status).toBe(status);

        const body = yield* response.json;
        expect(body).toMatchObject(expected);
        expect(JSON.stringify(body)).not.toContain("private-");

        const rpc = toRpc([post]);

        const rpcClient = yield* RpcTest.makeClient(rpc.group).pipe(
          Effect.provide(rpc.layer.pipe(Layer.provide(gates)))
        );

        const call = rpcClient.post(input);

        const rpcResult =
          decision === "allow" ? yield* call : yield* Effect.flip(call);

        expect(rpcResult).toMatchObject(expected);

        const tool = toToolkit([post]);

        const mcp = yield* makeMcpClient(
          McpServer.toolkit(tool.toolkit).pipe(
            Layer.provideMerge(tool.layer),
            Layer.provide(gates),
            Layer.provide(serverLayer)
          )
        );

        const result = yield* mcp["tools/call"]({
          name: "post",
          arguments: input,
        });

        expect(result.isError).toBe(decision !== "allow");

        if (decision === "allow") {
          expect(result.structuredContent).toEqual(input);
        } else {
          expect(JSON.stringify(result)).toContain(decision);
          expect(JSON.stringify(result)).not.toContain("private-");
        }

        const command = Command.runWith(toCommand(post), { version: "0.0.0" })([
          "--text",
          input.text,
          "--yes",
        ]).pipe(Effect.provide(gates));

        if (decision === "allow") {
          yield* command;
          expect(
            JSON.parse(String((yield* TestConsole.logLines).at(-1)))
          ).toEqual(input);
        } else {
          expect(yield* Effect.flip(command)).toMatchObject(expected);
          expect(yield* TestConsole.logLines).toEqual([]);
        }

        const codeMode = toCodeMode([post]);

        const codeClient = yield* makeMcpClient(
          McpServer.toolkit(codeMode.toolkit).pipe(
            Layer.provideMerge(codeMode.layer),
            Layer.provide(gates),
            Layer.provide(sandbox),
            Layer.provide(serverLayer)
          )
        );

        const code =
          "try { return await tools.post({ text: 'post' }); } catch (error) { return error; }";

        const executed = yield* codeClient["tools/call"]({
          name: "execute",
          arguments: { code },
        });

        expect(executed.structuredContent).toMatchObject({
          result: expected,
          toolCalls: ["post"],
        });
        expect(JSON.stringify(executed)).not.toContain("private-");

        expect(surfaces).toEqual(["http", "rpc", "mcp", "cli", "code-mode"]);

        if (decision !== "allow") {
          const typed = yield* client.capabilities
            .post({ payload: input })
            .pipe(Effect.flip);

          expect(typed).toBeInstanceOf(AuthorizationDenied);
          expect(typed).toMatchObject(expected);

          const uncaught = yield* codeClient["tools/call"]({
            name: "execute",
            arguments: { code: "return await tools.post({ text: 'post' });" },
          });

          expect(uncaught.isError).toBe(true);
          expect(JSON.stringify(uncaught.content)).toContain(decision);
        }

        expect(prompts).toBe(decision === "allow" ? 4 : 0);
        expect(runs).toBe(decision === "allow" ? 5 : 0);
      }).pipe(Effect.provide(services))
  );
}
