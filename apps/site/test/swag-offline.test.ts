import { expect, it } from "@effect/vitest";
import { IntakeTicket } from "@rat-stack/core/intake";
import { SWAG_OFFLINE } from "@rat-stack/core/swag";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../src/app.js";
import { api, mcp, shirt, ticketFrom } from "./fixtures/swag-inputs.js";
import { TestSandbox } from "./test-sandbox.js";

it.effect("without swag configured the page and every tool say offline", () =>
  Effect.gen(function* offline() {
    const { handler, dispose } = HttpRouter.toWebHandler(
      mischiefRoutes().pipe(
        Layer.provide(Layer.merge(TestSandbox, IntakeTicket.testLayer))
      )
    );

    yield* Effect.addFinalizer(() => Effect.promise(dispose));

    const send = (request: Request) =>
      Effect.promise(() => handler(request)).pipe(
        Effect.flatMap((response) =>
          Effect.promise(() => response.text()).pipe(
            Effect.map((body) => ({
              body,
              status: response.status,
              cache: response.headers.get("cache-control"),
            }))
          )
        )
      );

    const page = yield* send(new Request("https://ratstack.sh/swag"));
    expect(page.status).toBe(200);
    expect(ticketFrom(page.body)).toBe("");
    expect(page.body).toContain("offline");
    expect(page.cache).toContain("no-store");
    const wall = yield* send(new Request("https://ratstack.sh/swag/wall"));
    expect(wall.status).toBe(200);
    expect(wall.body).toContain("offline");
    expect(wall.cache).toContain("no-store");

    for (const [tool, input] of [
      ["swagStock", {}],
      ["swagWall", {}],
      [
        "requestSwag",
        shirt({ ticket: "test-ticket-1", spotCheck: "/lore/the-fence" }),
      ],
      [
        "swagRequest",
        { requestId: `swag_${"0".repeat(32)}`, secret: "0".repeat(64) },
      ],
    ] as const) {
      const http = yield* send(api(tool, input));
      expect(http.body).toContain(SWAG_OFFLINE);

      const overMcp = yield* send(mcp(tool, input));
      expect(overMcp.body).toContain(SWAG_OFFLINE.slice(0, 40));
    }
  })
);
