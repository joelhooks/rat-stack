import { expect, it } from "@effect/vitest";
import { ExecuteError } from "@rat-stack/capability/code-mode";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../../src/app.js";
import { siteSandbox } from "../../src/code-mode.js";
import { FileAssets } from "../generated-content.js";

it.effect(
  "the removed sandbox refuses a program before it calls a tool while direct tools keep answering",
  () =>
    Effect.gen(function* checkRemovedSandbox() {
      const { handler, dispose } = HttpRouter.toWebHandler(
        mischiefRoutes().pipe(
          Layer.provide(Layer.merge(FileAssets, siteSandbox({})))
        ),
        { disableLogger: true }
      );

      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const post = Effect.fnUntraced(function* post(
        path: string,
        body: Schema.Json
      ) {
        const response = yield* Effect.promise(() =>
          handler(
            new Request(`https://ratstack.sh${path}`, {
              body: JSON.stringify(body),
              headers: { "content-type": "application/json" },
              method: "POST",
            })
          )
        );

        return {
          body: yield* Effect.promise(() => response.json()),
          status: response.status,
        };
      });

      const refused = yield* post("/api/execute", {
        code: 'return await tools.search({ query: "effect" })',
      });

      const failure = yield* Schema.decodeUnknownEffect(ExecuteError)(
        refused.body
      );

      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(failure).toMatchObject({
        kind: "HostFailure",
        logs: [],
        retry: { safe: true, started: "no" },
        tag: "SandboxUnavailable",
        toolCalls: [],
      });

      const search = yield* post("/api/search", { limit: 1, query: "effect" });

      expect(search.status).toBe(200);
      expect(search.body).toMatchObject({ matches: [expect.anything()] });
    }).pipe(Effect.scoped)
);
