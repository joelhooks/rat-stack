import { expect, it } from "@effect/vitest";
import { openLegacySession } from "@rat-stack/capability/legacy-mcp";
import type { StoredSession } from "@rat-stack/capability/legacy-mcp";
import { SWAG_OFFLINE } from "@rat-stack/core/swag";
import { Effect, Option, Ref, Schema } from "effect";

import { legacyMcpRuntime } from "../src/agent-front-door.js";
import { TestSandbox } from "./test-sandbox.js";

type Forward = (request: Request) => Effect.Effect<Response>;

const withRuntime = <A, E, R>(
  use: (forward: Forward) => Effect.Effect<A, E, R>
) =>
  Effect.scoped(
    Effect.gen(function* runtimeScope() {
      return yield* use(yield* legacyMcpRuntime(TestSandbox));
    })
  );

const memoryStorage = Effect.gen(function* makeMemoryStorage() {
  const stored = yield* Ref.make(Option.none<StoredSession>());

  return {
    load: Ref.get(stored).pipe(Effect.map(Option.getOrUndefined)),
    save: (session: StoredSession) => Ref.set(stored, Option.some(session)),
  };
});

const rpc = (
  body: Readonly<Record<string, Schema.Json>>,
  sessionId?: string
) => {
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });

  if (sessionId !== undefined) {
    headers.set("mcp-protocol-version", "2025-06-18");
    headers.set("mcp-session-id", sessionId);
  }

  return new Request("https://ratstack.sh/mcp", {
    body: JSON.stringify({ jsonrpc: "2.0", ...body }),
    headers,
    method: "POST",
  });
};

const initialize = () =>
  rpc({
    id: 1,
    method: "initialize",
    params: {
      capabilities: {},
      clientInfo: { name: "codex", version: "1.0.0" },
      protocolVersion: "2025-06-18",
    },
  });

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json)
);

const readRpcText = Effect.fnUntraced(function* readRpcText(
  response: Response
) {
  const text = yield* Effect.promise(response.text.bind(response));

  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim());

  return events.find((event) => event.includes('"id"')) ?? events[0] ?? text;
});

it.effect("a legacy client initializes, lists tools, and calls search", () =>
  withRuntime((forward) =>
    Effect.gen(function* legacyClientFlow() {
      const storage = yield* memoryStorage;

      const session = yield* openLegacySession({
        forward,
        storage,
      });

      const initialized = yield* session.handle(initialize(), "ext-1");
      expect(initialized.status).toBe(200);
      expect(initialized.headers.get("mcp-session-id")).toBe("ext-1");
      expect(yield* readRpcText(initialized)).toContain('"protocolVersion"');

      const notified = yield* session.handle(
        rpc({ method: "notifications/initialized" }, "ext-1"),
        "ext-1"
      );

      expect(notified.status).toBe(202);

      const tools = yield* session.handle(
        rpc({ id: 2, method: "tools/list" }, "ext-1"),
        "ext-1"
      );

      expect(tools.status).toBe(200);
      const toolsText = yield* readRpcText(tools);
      expect(toolsText).toContain('"search"');
      expect(toolsText).toContain('"execute"');

      const search = yield* session.handle(
        rpc(
          {
            id: 3,
            method: "tools/call",
            params: { arguments: { query: "capability" }, name: "search" },
          },
          "ext-1"
        ),
        "ext-1"
      );

      expect(search.status).toBe(200);
      const result = yield* decodeJson(yield* readRpcText(search));
      expect(JSON.stringify(result)).toContain("ratstack://");
    })
  )
);

it.effect("a legacy session survives eviction of its object", () =>
  Effect.gen(function* survivesEviction() {
    const storage = yield* memoryStorage;

    yield* withRuntime((forward) =>
      Effect.gen(function* beforeEviction() {
        const session = yield* openLegacySession({
          forward,
          storage,
        });

        const initialized = yield* session.handle(initialize(), "ext-2");
        expect(initialized.status).toBe(200);
      })
    );

    yield* withRuntime((forward) =>
      Effect.gen(function* afterEviction() {
        const session = yield* openLegacySession({
          forward,
          storage,
        });

        const tools = yield* session.handle(
          rpc({ id: 2, method: "tools/list" }, "ext-2"),
          "ext-2"
        );

        expect(tools.status).toBe(200);
        expect([null, "ext-2"]).toContain(tools.headers.get("mcp-session-id"));
        expect(yield* readRpcText(tools)).toContain('"search"');
      })
    );
  })
);

it.effect("an unknown legacy session is not found", () =>
  withRuntime((forward) =>
    Effect.gen(function* unknownSession() {
      const storage = yield* memoryStorage;

      const session = yield* openLegacySession({
        forward,
        storage,
      });

      const tools = yield* session.handle(
        rpc({ id: 2, method: "tools/list" }, "ext-missing"),
        "ext-missing"
      );

      expect(tools.status).toBe(404);
    })
  )
);

it.effect(
  "a legacy session has no swag desk, so every swag tool answers offline",
  () =>
    withRuntime((forward) =>
      Effect.gen(function* legacySwag() {
        const session = yield* openLegacySession({
          forward,
          storage: yield* memoryStorage,
        });

        yield* session.handle(initialize(), "ext-swag");
        yield* session.handle(
          rpc({ method: "notifications/initialized" }, "ext-swag"),
          "ext-swag"
        );

        for (const [index, name, input] of [
          [10, "swagStock", {}],
          [13, "swagWall", {}],
          [
            11,
            "swagRequest",
            { requestId: `swag_${"0".repeat(32)}`, secret: "0".repeat(64) },
          ],
          [
            12,
            "requestSwag",
            {
              email: "ada@example.com",
              item: "hat",
              shipTo: {
                city: "Portland",
                country: "US",
                line1: "1 Main St",
                name: "Ada",
                postalCode: "97201",
              },
              size: "one-size",
              ticket: "synthetic-legacy-ticket",
              proof: {
                kind: "sin",
                category: "swallowed-error",
                language: "ts",
                snippet: "try {\n  await charge(order)\n} catch {}\n",
              },
              receipt: {
                citations: [
                  {
                    route: "/lore/the-fence",
                    quote: "A synthetic quote for a legacy session.",
                    fit: "This codebase has no lint gate on empty catch blocks.",
                  },
                  {
                    route: "/systems/fence",
                    quote: "Another synthetic quote for the same session.",
                    fit: "Its hooks would stop this commit before it reaches review.",
                  },
                ],
              },
              wall: "hide",
            },
          ],
        ] as const) {
          const called = yield* session.handle(
            rpc(
              {
                id: index,
                method: "tools/call",
                params: { arguments: input, name },
              },
              "ext-swag"
            ),
            "ext-swag"
          );

          expect(yield* readRpcText(called)).toContain(
            SWAG_OFFLINE.slice(0, 40)
          );
        }
      })
    )
);
