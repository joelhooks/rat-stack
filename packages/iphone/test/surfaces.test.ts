import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import { Effect, Layer, Option } from "effect";

import {
  makeMcpClient,
  serverLayer,
} from "../../capability/test/mcp-harness.js";
import { Owned, UnverifiedScreen } from "../src/driver.js";
import { makeFakePhone } from "../src/fake.js";
import {
  IphoneAudit,
  IphoneSessions,
  iphoneReadSurfaces,
} from "../src/index.js";

it.effect(
  "MCP and Code Mode never list or enter iPhone reads for a different principal class",
  () =>
    Effect.gen(function* checkSurfaces() {
      const fake = makeFakePhone({
        locked: false,
        screenshot: UnverifiedScreen.make({}),
        elements: { elements: [], truncated: false },
        currentApp: {
          app: { bundleId: "test.settings" },
          visibility: Owned.make({ owner: "owner" }),
        },
      });

      let live = true;

      const runtime = Layer.mergeAll(
        fake.layer,
        Layer.succeed(IphoneAudit, {
          record: Effect.fn("TestAudit.record")(() => Effect.void),
        }),
        Layer.succeed(IphoneSessions, {
          find: Effect.fn("TestSessions.find")((caller: string) =>
            Effect.sync(() =>
              caller === "session" && live
                ? Option.some({
                    principalClass: "shitrat-session",
                    person: "owner",
                  } as const)
                : Option.none()
            )
          ),
        })
      );

      const surfaces = iphoneReadSurfaces(({ authorization }) =>
        Effect.succeed(authorization)
      );

      const app = surfaces.mcp.pipe(
        Layer.provide(serverLayer),
        Layer.provide(runtime)
      );

      const allowedHeaders = { authorization: "session" };
      const deniedHeaders = { authorization: "other-session" };
      const guest = { code: "return await tools.iphone_current_app({});" };
      const mcp = yield* makeMcpClient(app, () => allowedHeaders);
      const denied = yield* makeMcpClient(app, () => deniedHeaders);
      const call = { name: "iphone_current_app", arguments: {} };

      expect(
        (yield* mcp["tools/list"]({})).tools.map(({ name }) => name).toSorted()
      ).toEqual([
        "iphone_accessibility_tree",
        "iphone_current_app",
        "iphone_screenshot",
      ]);
      expect(JSON.stringify(yield* mcp["tools/call"](call))).toContain(
        "test.settings"
      );
      expect(
        yield* surfaces.codeMode
          .declarations(allowedHeaders)
          .pipe(Effect.provide(runtime))
      ).toContain("iphone_current_app");

      const result = yield* surfaces.codeMode
        .execute(allowedHeaders, guest)
        .pipe(Effect.provide(runtime));

      expect(result.result).toEqual({ bundleId: "test.settings" });
      expect(fake.calls).toEqual([
        "status",
        "currentApp",
        "status",
        "currentApp",
      ]);

      expect((yield* denied["tools/list"]({})).tools).toEqual([]);
      expect(
        JSON.stringify(yield* Effect.result(denied["tools/call"](call)))
      ).not.toContain("test.settings");
      expect(
        yield* surfaces.codeMode
          .declarations(deniedHeaders)
          .pipe(Effect.provide(runtime))
      ).toBeUndefined();
      expect(
        yield* Effect.flip(
          surfaces.codeMode
            .execute(deniedHeaders, guest)
            .pipe(Effect.provide(runtime))
        )
      ).toHaveProperty("_tag", "AuthorizationDenied");

      live = false;
      expect((yield* mcp["tools/list"]({})).tools).toEqual([]);
      expect(
        yield* surfaces.codeMode
          .declarations(allowedHeaders)
          .pipe(Effect.provide(runtime))
      ).toBeUndefined();
      expect(fake.calls).toEqual([
        "status",
        "currentApp",
        "status",
        "currentApp",
      ]);
    }).pipe(
      Effect.provide(layerSubprocess().pipe(Layer.provide(NodeServices.layer)))
    )
);
