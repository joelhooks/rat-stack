import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Schema, Terminal } from "effect";
import { McpSchema, McpServer } from "effect/ai";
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
      expect(calls).toEqual(["authorize", "approve", "authorize", "handler"]);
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
      const refusal = yield* invoke("restricted", {});
      expect(refusal).toHaveProperty("error._tag", "PermissionDenied");
      expect(refusal).toMatchObject({
        ok: false,
        diagnostic: { kind: "PermissionDenied" },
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

const verdicts = {
  active: "allow",
  downgraded: "forbidden",
  removed: "unauthenticated",
  revoked: "forbidden",
  unavailable: "unknown-fail-closed",
} as const;

const decisions = [
  ["removed", "removed", 401],
  ["revoked", "revoked", 403],
  ["unavailable", "unavailable", 503],
  ["active", "active", 200],
  ["active", "revoked", 403],
  ["active", "downgraded", 403],
  ["active", "removed", 401],
  ["active", "unavailable", 503],
] as const;

for (const [initial, after, status] of decisions) {
  const decision = verdicts[after];
  it.effect(
    `all projections enforce ${decision} for authority ${initial} → ${after} across approval`,
    () =>
      Effect.gen(function* compareSurfaces() {
        const calls: string[] = [];
        let authority: keyof typeof verdicts = initial;

        const approve = Effect.fnUntraced(function* approve() {
          calls.push("approve");
          authority = after;

          return yield* Effect.void;
        });

        const checkCall = (surface: string) => {
          const expectedCalls =
            initial === "active" ? [surface, "approve", surface] : [surface];

          if (decision === "allow") {
            expectedCalls.push("handler");
          }

          expect(calls).toEqual(expectedCalls);
          calls.length = 0;
          authority = initial;
        };

        const post = implement(postContract, (value) => {
          calls.push("handler");

          return Effect.succeed(value);
        });

        const gates = Layer.merge(
          Layer.succeed(Approval, Approval.of({ approve })),
          Layer.succeed(
            Authorize,
            Authorize.of({
              authorize: Effect.fnUntraced(function* decide(request) {
                calls.push(request.surface);
                expect(request.input).toEqual(input);

                const verdict = verdicts[authority];

                if (verdict !== "allow") {
                  return yield* new AuthorizationDenied({
                    capabilityName: "private-name",
                    reason: "private-reason",
                    verdict,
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

        checkCall("http");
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

        checkCall("rpc");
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

        checkCall("mcp");
        expect(result.isError).toBe(decision !== "allow");

        if (decision === "allow") {
          expect(result.structuredContent).toEqual(input);
        } else {
          expect(result._meta?.[McpSchema.TOOL_ERROR_META_KEY]).toEqual({
            kind: "failure",
            tag: "AuthorizationDenied",
          });
          expect(result.content).toMatchObject([
            {
              type: "text",
              text: AuthorizationDenied.refusal("post", decision).message,
            },
          ]);
          expect(JSON.stringify(result)).not.toContain("private-");
        }

        const terminal = yield* Terminal.Terminal;
        const consent = yield* Queue.make<Terminal.UserInput>();
        yield* Queue.offer(consent, {
          input: Option.some("y"),
          key: { ctrl: false, meta: false, name: "y", shift: false },
        });

        const command = Command.runWith(
          toCommand(post, { promptForApproval: true }),
          { version: "0.0.0" }
        )(["--text", input.text]).pipe(
          Effect.provide(gates),
          Effect.provideService(Terminal.Terminal, {
            ...terminal,
            display: () => Effect.void,
            readInput: Effect.as(approve(), consent),
          })
        );

        if (decision === "allow") {
          yield* command;
          expect(
            JSON.parse(String((yield* TestConsole.logLines).at(-1)))
          ).toEqual(input);
        } else {
          expect(yield* Effect.flip(command)).toMatchObject(expected);
          expect(yield* TestConsole.logLines).toEqual([]);
        }

        checkCall("cli");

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

        checkCall("code-mode");

        if (decision === "allow") {
          expect(executed.structuredContent).toMatchObject({
            result: expected,
          });
        }

        expect(executed.structuredContent).toMatchObject({
          toolCalls: ["post"],
        });
        expect(JSON.stringify(executed)).not.toContain("private-");

        if (decision !== "allow") {
          const typed = yield* client.capabilities
            .post({ payload: input })
            .pipe(Effect.flip);

          checkCall("http");
          expect(typed).toBeInstanceOf(AuthorizationDenied);
          expect(typed).toMatchObject(expected);

          const uncaught = yield* codeClient["tools/call"]({
            name: "execute",
            arguments: { code: "return await tools.post({ text: 'post' });" },
          });

          checkCall("code-mode");
          expect(uncaught.isError).toBe(true);
          expect(executed.structuredContent).toHaveProperty(
            "result._tag",
            "PermissionDenied"
          );
          const text = JSON.stringify(uncaught.content);
          expect(text).toContain("Permission denied");
          expect(text).not.toContain(decision);
          expect(JSON.stringify(executed.structuredContent)).not.toContain(
            decision
          );
          expect(JSON.stringify(executed.structuredContent)).not.toContain(
            "capabilityName"
          );
        }
      }).pipe(Effect.provide(services))
  );
}
