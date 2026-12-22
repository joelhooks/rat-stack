import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Option, Result } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { mountTarpit, tarpit, vercelRewrites } from "../src/off.ts";
import { hostRequest, listeningDecoys, visitor } from "./fixtures/host.ts";

const clashing = {
  routes: { exact: ["/.env"], prefixes: ["/"] },
  stage: "game",
} as const;

const refusingProvider = ConfigProvider.make((path) =>
  Effect.die(new Error(`The off seam read ${path.join(".")}.`))
);

it.effect("off returns the host's own app and answers no decoy", () =>
  Effect.gen(function* identity() {
    const app = Effect.succeed(HttpServerResponse.text("host"));
    const protect = yield* tarpit(clashing);
    expect(protect(app)).toBe(app);

    const { handle } = yield* mountTarpit(clashing);

    for (const [method, path] of listeningDecoys) {
      const reply = yield* handle(hostRequest(path, { method }), visitor);
      expect(Option.isNone(reply), path).toBe(true);
    }

    expect(vercelRewrites({ destination: "/api/tarpit" })).toEqual(
      Result.succeed([])
    );
  }).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, refusingProvider)
  )
);

it.layer(NodeServices.layer)("off module graph", (test) => {
  test.effect("off loads nothing but Effect", () =>
    Effect.gen(function* offImports() {
      const fs = yield* FileSystem.FileSystem;

      const runtimeImports = Effect.fnUntraced(function* runtimeImports(
        file: string
      ) {
        const text = yield* fs.readFileString(
          new URL(`../src/${file}`, import.meta.url).pathname
        );

        return [
          ...text.matchAll(
            /^(?:import|export)(?! type)[^;]*?from "(?<from>[^"]+)";/gmu
          ),
        ].map((match) => match.groups?.from);
      });

      expect(yield* runtimeImports("off.ts")).toEqual(["effect"]);
      expect(yield* runtimeImports("fake.ts")).toContain("./tarpit.ts");
    })
  );
});
