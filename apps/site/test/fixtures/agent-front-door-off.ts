import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";

import { markdownDiscoveryLinks } from "../../scripts/agent-discovery.js";
import { renderAgentPage } from "../../scripts/component-registry.js";
import { readerCopyPrompts } from "../../scripts/reader-body-flags.js";
import {
  errorActionsMarkdown,
  searchPageText,
} from "../../scripts/reader-instructions.js";
import { mischiefRoutes, readerResponseHeaders } from "../../src/app.js";
import { ContentStore } from "../../src/content-store.js";
import { rateLimitNamespaceIds } from "../../src/rate-limits.js";
import { withReaderWebsite } from "../../src/reader-website.js";
import { swagSubmitNamespaceId } from "../../src/swag/swag-limits.js";
import { FileAssets } from "../generated-content.js";
import { TestSandbox } from "../test-sandbox.js";

it("keeps search and recovery instructions useful without hosted tools", () => {
  expect(searchPageText).toContain("/search?q=cartridge");
  expect(searchPageText).not.toContain("call it directly");
  expect(errorActionsMarkdown).toContain("- [Change log](/log)\n");

  for (const text of [
    searchPageText,
    errorActionsMarkdown,
    ...readerCopyPrompts("https://ratstack.sh").map((prompt) => prompt.text),
  ]) {
    expect(text).not.toMatch(
      /agent guide|MCP server|HTTP API|\/(?:mcp|api\/|llms\.txt|openapi\.json|\.well-known)/iu
    );
  }
});

it.effect(
  "serves reader, RPC and assets without discovery or hosted transports",
  () =>
    Effect.gen(function* removedFrontDoor() {
      expect(markdownDiscoveryLinks("/")).toEqual([
        { href: "/", rel: "alternate", type: "text/markdown" },
      ]);
      expect(renderAgentPage("# Reader", "/", "Reader")).not.toContain(
        "/llms.txt"
      );

      const store = yield* ContentStore.pipe(
        Effect.provide(ContentStore.layer.pipe(Layer.provide(FileAssets)))
      );

      const reader = {
        fetch: (request: Request) =>
          Promise.resolve(
            new Response(new URL(request.url).pathname, {
              headers: { "content-type": "text/html" },
            })
          ),
      };

      const { handler, dispose } = HttpRouter.toWebHandler(
        mischiefRoutes({
          contentStore: store,
          staticCache: {
            match: () => Promise.resolve(new Response("stale discovery")),
            put: () => Promise.resolve(),
          },
          webBotAuth: { enabled: true },
        }).pipe(Layer.provide(TestSandbox)),
        {
          disableLogger: true,
          middleware: withReaderWebsite(reader, readerResponseHeaders(store)),
        }
      );

      const send: (request: Request) => Promise<Response> = handler;

      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      for (const [path, method] of [
        ["/api/search", "POST"],
        ["/api/execute", "POST"],
        ["/mcp", "GET"],
        ["/mcp", "POST"],
        ["/a2a", "POST"],
        ["/openapi.json", "GET"],
        ["/llms.txt", "GET"],
        ["/llms-full.txt", "GET"],
        ["/auth.md", "GET"],
        ["/.well-known/agent-card.json", "GET"],
        ["/.well-known/mcp.json", "GET"],
        ["/.well-known/agent-skills/index.json", "GET"],
        ["/.well-known/agent-skills/executor/index.json", "GET"],
        ["/.well-known/http-message-signatures-directory", "GET"],
      ] as const) {
        const response = yield* Effect.promise(
          send.bind(
            undefined,
            new Request(`https://ratstack.sh${path}`, { method })
          )
        );

        expect(response.status, path).toBe(404);
        expect(response.headers.has("link")).toBe(false);
      }

      for (const [path, accept, expected] of [
        ["/", "text/markdown", "Rat Stack"],
        ["/lore", "text/html", "/lore"],
        ["/assets/main.js", "*/*", "/assets/main.js"],
        ["/rpc", "*/*", "/rpc"],
        [
          "/vectors/authority-boundary.v1.json",
          "*/*",
          "owner/session/personal-workspace/read",
        ],
      ] as const) {
        const response = yield* Effect.promise(
          send.bind(
            undefined,
            new Request(`https://ratstack.sh${path}`, {
              method: path === "/rpc" ? "POST" : "GET",
              headers: { accept },
            })
          )
        );

        expect(response.status, path).toBe(200);
        expect(response.headers.has("link")).toBe(false);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(yield* Effect.promise(response.text.bind(response))).toContain(
          expected
        );
      }

      for (const [path, expected] of [
        ["/search.md?q=q9q9q90000", "0 matches"],
        ["/search.md?kind=person&kind=skill", "one request per kind"],
        ["/suggest", "issue forms"],
        ["/swag", "/swag/wall"],
      ] as const) {
        const response = yield* Effect.promise(
          send.bind(undefined, new Request(`https://ratstack.sh${path}`))
        );

        const text = yield* Effect.promise(response.text.bind(response));
        expect(text, path).toContain(expected);
        expect(text, path).not.toMatch(/\/mcp|\/api\/|\/llms\.txt/u);
      }

      expect(rateLimitNamespaceIds("prod")).toEqual({ INTEREST_PER_IP: 1004 });
      expect(swagSubmitNamespaceId("prod")).toBe(1005);
    })
);
