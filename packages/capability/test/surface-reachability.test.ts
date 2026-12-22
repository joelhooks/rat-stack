import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Option, Schema } from "effect";
import { McpServer } from "effect/ai";
import { CliOutput, Command } from "effect/cli";
import { Etag, HttpPlatform } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { RpcTest } from "effect/rpc";
import { TestConsole } from "effect/testing";

import { SurfaceKind } from "../src/authority-matrix.js";
import {
  AuthorizationDenied,
  Authorize,
  defineContract,
  implement,
  invokerFor,
  toCommand,
  toHttpApi,
  toRpc,
  toToolkit,
} from "../src/index.js";
import { makeMcpClient, serverLayer } from "./mcp-harness.js";

type Surface = typeof SurfaceKind.Type;

const surfaces = SurfaceKind.literals;

const allowLists = Array.from({ length: 2 ** surfaces.length }, (_, mask) =>
  surfaces.filter((_surface, bit) => Math.floor(mask / 2 ** bit) % 2 === 1)
);

const input = { text: "post" };

const makePost = (allowed: readonly Surface[], effects: string[]) =>
  implement(
    defineContract("post", {
      authorization: {
        action: "write-post",
        policyClass: "invoke",
        surfaces: allowed,
      },
      description: "Post to a synthetic channel",
      failure: Schema.Never,
      input: Schema.Struct({ text: Schema.String }),
      output: Schema.Struct({ text: Schema.String }),
    }),
    (value) =>
      Effect.sync(() => {
        effects.push(value.text);

        return value;
      })
  );

type Post = ReturnType<typeof makePost>;

const services = Layer.mergeAll(
  Etag.layerWeak,
  HttpPlatform.layer,
  TestConsole.layer,
  CliOutput.layer(CliOutput.defaultFormatter({ colors: false })),
  Authorize.allowAll
).pipe(Layer.provideMerge(NodeServices.layer));

const Reply = Schema.fromJsonString(Schema.Struct({ text: Schema.String }));

const callers = {
  session: Effect.fnUntraced(function* session(post: Post) {
    return yield* post.handler(input).pipe(Effect.option);
  }),
  http: Effect.fnUntraced(function* http(post: Post) {
    const { api, layer } = toHttpApi("Reachability", [post]);

    const client = yield* HttpApiTest.groups(api, ["capabilities"]).pipe(
      Effect.provide(layer)
    );

    return yield* client.capabilities.post({ payload: input }).pipe(
      Effect.asSome,
      Effect.catchTag("AuthorizationDenied", () => Effect.succeedNone)
    );
  }),
  rpc: Effect.fnUntraced(function* rpc(post: Post) {
    const { group, layer } = toRpc([post]);

    const client = yield* RpcTest.makeClient(group).pipe(Effect.provide(layer));

    return yield* client.post(input).pipe(
      Effect.asSome,
      Effect.catchTag("AuthorizationDenied", () => Effect.succeedNone)
    );
  }),
  mcp: Effect.fnUntraced(function* mcp(post: Post) {
    const { layer, toolkit } = toToolkit([post]);

    const client = yield* makeMcpClient(
      McpServer.toolkit(toolkit).pipe(
        Layer.provideMerge(layer),
        Layer.provide(Authorize.allowAll),
        Layer.provide(serverLayer)
      )
    );

    const result = yield* client["tools/call"]({
      name: "post",
      arguments: input,
    });

    return result.isError === true
      ? Option.none()
      : Option.some(result.structuredContent);
  }),
  cli: Effect.fnUntraced(function* cli(post: Post) {
    const before = (yield* TestConsole.logLines).length;

    const exit = yield* Command.runWith(toCommand(post), { version: "0.0.0" })([
      "--text",
      input.text,
    ]).pipe(Effect.option);

    if (Option.isNone(exit)) {
      return exit;
    }

    const line = (yield* TestConsole.logLines).slice(before).join("\n");

    return Option.some(yield* Schema.decodeEffect(Reply)(line));
  }),
  "code-mode": Effect.fnUntraced(function* codeMode(post: Post) {
    const invoke = yield* invokerFor([post]);
    const result = yield* invoke("post", input);

    return result.ok ? Option.some(result.value) : Option.none();
  }),
};

for (const surface of surfaces) {
  it.effect(
    `${surface} reaches the handler exactly when the contract lists it, across all ${allowLists.length} allow-lists`,
    () =>
      Effect.gen(function* everyAllowList() {
        for (const allowed of allowLists) {
          const effects: string[] = [];
          const result = yield* callers[surface](makePost(allowed, effects));
          const reachable = allowed.includes(surface);

          expect({ allowed, effects, result }).toEqual({
            allowed,
            effects: reachable ? [input.text] : [],
            result: reachable ? Option.some(input) : Option.none(),
          });
        }
      }).pipe(Effect.scoped, Effect.provide(services))
  );
}

for (const [handler, rechecks, writes] of [
  ["that trusts the earlier check", false, 1],
  ["that rechecks in its commit step", true, 0],
] as const) {
  it.effect(
    `authority revoked after the final check leaves ${writes} writes from a handler ${handler}`,
    () =>
      Effect.gen(function* revokeDuringHandler() {
        const entered = yield* Deferred.make<true>();
        const resume = yield* Deferred.make<true>();
        const written: string[] = [];
        let granted = true;

        const post = implement(
          defineContract("post", {
            authorization: { action: "write-post", policyClass: "invoke" },
            description: "Post after a pause",
            failure: Schema.Never,
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Struct({ committed: Schema.Boolean }),
          }),
          Effect.fnUntraced(function* pausedPost({ text }) {
            yield* Deferred.succeed(entered, true);
            yield* Deferred.await(resume);

            return yield* Effect.sync(() => {
              const committed = granted || !rechecks;

              if (committed) {
                written.push(text);
              }

              return { committed };
            });
          })
        );

        const policy = Authorize.of({
          authorize: Effect.fnUntraced(function* authorize({ capabilityName }) {
            if (!granted) {
              return yield* AuthorizationDenied.refusal(
                capabilityName,
                "forbidden"
              );
            }

            return yield* Effect.void;
          }),
        });

        const run = post
          .handler(input)
          .pipe(Effect.provideService(Authorize, policy));

        const fiber = yield* Effect.forkChild(run);
        yield* Deferred.await(entered);
        granted = false;
        yield* Deferred.succeed(resume, true);

        expect(yield* Fiber.join(fiber)).toEqual({ committed: writes === 1 });
        expect(written).toHaveLength(writes);
        expect(yield* Effect.flip(run)).toBeInstanceOf(AuthorizationDenied);
      })
  );
}
