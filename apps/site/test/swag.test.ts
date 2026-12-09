import { expect, it } from "@effect/vitest";
import { IntakeTicket } from "@rat-stack/core/intake";
import {
  SWAG_OFFLINE,
  SWAG_REQUEST_NOT_FOUND,
  SWAG_TICKET_REFUSED,
  SwagReceipt,
  SwagRequestOutput,
} from "@rat-stack/core/swag";
import { generateDropKeys } from "@rat-stack/swag/Contact/ContactSeal";
import { Intake } from "@rat-stack/swag/Intake.context";
import { IntakeToken } from "@rat-stack/swag/Intake.middleware";
import { Operator } from "@rat-stack/swag/Operator.context";
import { SetCount } from "@rat-stack/swag/Shelf/SetCount.command";
import { SetShipTo } from "@rat-stack/swag/Shelf/SetShipTo.command";
import { Shelf } from "@rat-stack/swag/Shelf/Shelf.aggregate";
import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";
import { Country } from "@rat-stack/swag/Shelf/SwagValues";
import { SwagIntakeApi } from "@rat-stack/swag/SwagIntakeApi.api";
import { Unauthorized } from "@rat-stack/swag/Unauthorized.rejection";
import {
  Deferred,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  Redacted,
  Schema,
  Tracer,
} from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { makeSwagWorld } from "../../../packages/swag/test/swag-world.ts";
import { mischiefRoutes } from "../src/app.js";
import type { MischiefRouteOptions } from "../src/app.js";
import { memoryEvents } from "../src/events.js";
import type { ServiceFetcher } from "../src/suggestions/catalog-queue.js";
import type { SwagOptions } from "../src/swag/swag-request.js";
import { TestSandbox } from "./test-sandbox.js";

const intakeToken = "synthetic-swag-intake-token";

const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "SwagTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const ticketFrom = (page: string) =>
  /ticket is: `(?<ticket>[^`]+)`/u.exec(page)?.groups?.ticket ?? "";

const bearerOnly = Layer.succeed(IntakeToken, (effect, { headers }) =>
  headers.authorization === `Bearer ${intakeToken}`
    ? Effect.provideService(effect, Intake, { authenticated: true })
    : Effect.fail(new Unauthorized())
);

interface VaultLog {
  readonly written: Map<string, string>;
  readonly writes: string[];
  readonly forgotten: string[];
}

const intakeTags = ["SubmitRequest", "SwagRequestStatus", "WithdrawRequest"];

const swagServiceHolding = Effect.fn("swagServiceHolding")(function* serveSwag(
  holdSubmits: number
) {
  const calls: string[] = [];
  const authorizations = new Set<string | undefined>();
  const allSubmitted = yield* Deferred.make<boolean>();
  let submits = 0;
  const world = makeSwagWorld();
  const context = yield* Layer.build(world.layer);

  yield* Effect.gen(function* stockTheShelf() {
    const shelves = yield* Shelf;

    yield* shelves.send(
      SHELF,
      new SetShipTo({ countries: [Country.make("US")] })
    );
    yield* shelves.send(SHELF, new SetCount({ sku: "shirt-l", count: 2 }));
  }).pipe(
    Effect.provideService(Operator, { authenticated: true }),
    Effect.provideContext(context)
  );

  const routes = Layer.unwrap(
    Effect.gen(function* hostIntake() {
      const api = yield* SwagIntakeApi;

      const tapIntake = Effect.gen(function* tapIntake() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = yield* request.text.pipe(Effect.orDie);
        const tag = intakeTags.find((name) => body.includes(name)) ?? "other";

        calls.push(tag);
        authorizations.add(request.headers.authorization);

        if (tag === "SubmitRequest" && holdSubmits > 0) {
          submits += 1;

          if (submits >= holdSubmits) {
            yield* Deferred.succeed(allSubmitted, true);
          }

          yield* Deferred.await(allSubmitted);
        }

        return yield* api.fetch.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request(request.originalUrl, {
                body,
                headers: { ...request.headers },
                method: request.method,
              })
            )
          )
        );
      });

      return HttpRouter.add("*", "/*", tapIntake);
    })
  ).pipe(
    Layer.provide(bearerOnly),
    Layer.provide(Layer.succeedContext(context))
  );

  const { dispose, handler } = HttpRouter.toWebHandler(routes, {
    disableLogger: true,
  });

  yield* Effect.addFinalizer(() => Effect.promise(dispose));

  const respond: (request: Request) => Promise<Response> = handler;

  const fetcher: ServiceFetcher = { fetch: respond };

  return { authorizations, calls, fetcher };
});

const swagService = swagServiceHolding(0).pipe(
  Effect.map(({ fetcher }) => fetcher)
);

const swagOptions = (fetcher: ServiceFetcher, vault: VaultLog) =>
  Effect.gen(function* buildSwagOptions() {
    const drop = yield* generateDropKeys.pipe(Effect.orDie);

    return {
      fetcher,
      keys: {
        intakeToken: Redacted.make(intakeToken),
        pepper: Redacted.make("synthetic-swag-pepper"),
        idKey: Redacted.make("synthetic-swag-id-key"),
        sealPublicKey: drop.publicKey,
      },
      vault: {
        write: (requestId, envelope) =>
          Effect.sync(() => {
            vault.writes.push(requestId);
            vault.written.set(requestId, envelope);
          }),
        forget: (requestId) =>
          Effect.sync(() => {
            vault.forgotten.push(requestId);
          }),
      },
      limits: {
        perAddress: () => Effect.succeed(true),
        global: () => Effect.succeed(true),
      },
    } satisfies SwagOptions;
  });

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- JSON.stringify hands its replacer every value in the tree, so it is unknown by contract
const withErrorText = (_key: string, value: unknown) =>
  Predicate.isError(value)
    ? {
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: value.cause,
      }
    : value;

const serve = (options: MischiefRouteOptions) =>
  Effect.gen(function* serveRoutes() {
    const spans: Tracer.NativeSpan[] = [];
    const logs: unknown[] = [];
    const captured = yield* memoryEvents("synthetic-salt");

    const services = yield* Layer.build(
      Layer.mergeAll(
        IntakeTicket.testLayer,
        Logger.layer([Logger.make(({ message }) => logs.push(message))]),
        Layer.succeed(
          Tracer.Tracer,
          Tracer.make({
            span: (spanOptions) => {
              const span = new Tracer.NativeSpan(spanOptions);
              spans.push(span);

              return span;
            },
          })
        )
      )
    );

    const router = mischiefRoutes(options).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeedContext(services), TestSandbox))
    );

    const { dispose, handler } = HttpRouter.toWebHandler(
      Layer.provideMerge(router, Layer.succeedContext(services)),
      {
        middleware: captured.capture({
          captureCity: true,
          identityMode: "daily",
          runInBackground: (effect) => effect,
        }),
      }
    );

    yield* Effect.addFinalizer(() => Effect.promise(dispose));

    const send = (request: Request) =>
      Effect.promise(() => handler(request, services)).pipe(
        Effect.flatMap((response) =>
          Effect.promise(() => response.text()).pipe(
            Effect.map((body) => ({ body, status: response.status }))
          )
        )
      );

    const observed = Effect.gen(function* observedTelemetry() {
      return JSON.stringify(
        {
          events: yield* captured.recorded,
          logs,
          spans: spans.map((span) => ({
            attributes: [...span.attributes],
            events: (span._events ?? []).map(([name, _time, attributes]) => ({
              attributes,
              name,
            })),
            name: span.name,
          })),
        },
        withErrorText
      );
    });

    return { observed, recorded: captured.recorded, send };
  });

const mcpHeaders = (tool: string) => ({
  accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2026-07-28",
  "Mcp-Method": "tools/call",
  "Mcp-Name": tool,
});

const post = (
  path: string,
  body: string,
  headers: Record<string, string> = {}
) =>
  new Request(`https://ratstack.sh${path}`, {
    body,
    headers: {
      "cf-connecting-ip": "203.0.113.41",
      "content-type": "application/json",
      ...headers,
    },
    method: "POST",
  });

const api = (tool: string, input: Schema.Json) =>
  post(`/api/${tool}`, JSON.stringify(input));

const mcp = (tool: string, input: Schema.Json) =>
  post(
    "/mcp",
    JSON.stringify({
      id: tool,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { _meta: metadata, arguments: input, name: tool },
    }),
    mcpHeaders(tool)
  );

const McpResult = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  })
);

const mcpText = (body: string) =>
  Schema.decodeEffect(McpResult)(body).pipe(
    Effect.map(({ result }) => result.content.map(({ text }) => text).join(""))
  );

const shirt = (ticket: string, size = "l") => ({
  item: "shirt",
  size,
  email: "Ada.Canary+swag@example.test",
  shipTo: {
    name: "Ada Canary",
    line1: "1 Canary Street",
    city: "Portland",
    postalCode: "97201",
    country: "US",
  },
  ticket,
});

const pageTicket = (
  send: (request: Request) => Effect.Effect<{ body: string; status: number }>
) =>
  send(
    new Request("https://ratstack.sh/swag", {
      headers: { "cf-connecting-ip": "203.0.113.41" },
    })
  ).pipe(Effect.map(({ body }) => ticketFrom(body)));

it.effect(
  "an agent takes a ticket, requests a shirt, retries, checks over MCP and withdraws",
  () =>
    Effect.gen(function* requestAndWithdraw() {
      const vault: VaultLog = { written: new Map(), writes: [], forgotten: [] };
      const service = yield* swagServiceHolding(0);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { recorded, send } = yield* serve({ swag });

      const ticket = yield* pageTicket(send);
      expect(ticket).toMatch(/^test-ticket-/u);

      const first = yield* send(api("requestSwag", shirt(ticket)));
      expect(first.status).toBe(200);

      const receipt = yield* Schema.decodeEffect(
        Schema.fromJsonString(SwagReceipt)
      )(first.body);

      expect(vault.written.size).toBe(1);
      expect([...vault.written.values()].join("")).not.toContain("Canary");

      const retry = yield* send(api("requestSwag", shirt(ticket)));
      expect(retry.body).toBe(first.body);
      expect(vault.writes).toEqual([receipt.requestId]);

      const swapped = yield* send(api("requestSwag", shirt(ticket, "m")));
      expect(swapped.body).toContain(SWAG_TICKET_REFUSED);

      service.calls.length = 0;

      const status = yield* send(
        mcp("swagRequest", {
          requestId: receipt.requestId,
          secret: receipt.secret,
        })
      ).pipe(
        Effect.flatMap(({ body }) => mcpText(body)),
        Effect.flatMap(
          Schema.decodeEffect(Schema.fromJsonString(SwagRequestOutput))
        )
      );

      expect(service.calls).toEqual(["SwagRequestStatus"]);
      expect(status).toEqual({
        requestId: receipt.requestId,
        item: "shirt",
        size: "l",
        status: "pending",
        addressKept: true,
      });

      const wrongSecret = yield* send(
        api("swagRequest", {
          requestId: receipt.requestId,
          secret: receipt.secret.replace(/^./u, (head) =>
            head === "a" ? "b" : "a"
          ),
        })
      );

      expect(wrongSecret.body).toContain(SWAG_REQUEST_NOT_FOUND);

      const withdrawn = yield* send(
        api("swagRequest", {
          requestId: receipt.requestId,
          secret: receipt.secret,
          withdraw: true,
        })
      ).pipe(
        Effect.flatMap(({ body }) =>
          Schema.decodeEffect(Schema.fromJsonString(SwagRequestOutput))(body)
        )
      );

      expect(withdrawn.status).toBe("withdrawn");
      expect(withdrawn.addressKept).toBe(false);
      expect(vault.forgotten).toEqual([receipt.requestId]);

      const replay = yield* send(api("requestSwag", shirt(ticket)));
      expect(replay.body).toContain(SWAG_TICKET_REFUSED);
      expect(replay.body).not.toContain("pending");
      expect(vault.writes).toEqual([receipt.requestId]);
      expect([...service.authorizations]).toEqual([`Bearer ${intakeToken}`]);
      expect(yield* recorded).toEqual([]);
    })
);

it.effect(
  "two racing copies of one request share a receipt and write the vault once",
  () =>
    Effect.gen(function* racingRetries() {
      const vault: VaultLog = { written: new Map(), writes: [], forgotten: [] };
      const service = yield* swagServiceHolding(2);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { send } = yield* serve({ swag });

      const ticket = yield* pageTicket(send);

      const [first, second] = yield* Effect.all(
        [
          send(api("requestSwag", shirt(ticket))),
          send(api("requestSwag", shirt(ticket))),
        ],
        { concurrency: 2 }
      );

      expect(first.status).toBe(200);
      expect(second.body).toBe(first.body);
      expect(
        service.calls.filter((tag) => tag === "SubmitRequest")
      ).toHaveLength(2);
      expect(vault.writes).toHaveLength(1);
    })
);

it.effect(
  "a ticket from another page never buys swag, and a swag ticket buys nothing else",
  () =>
    Effect.gen(function* crossChannel() {
      const vault: VaultLog = { written: new Map(), writes: [], forgotten: [] };
      const fetcher = yield* swagService;
      const swag = yield* swagOptions(fetcher, vault);

      const { send } = yield* serve({
        swag,
        suggestions: {
          probe: (source) => Effect.succeed(Option.some(source)),
          queue: {
            available: true,
            record: () => Effect.succeed({ outcome: "new" as const }),
          },
        },
      });

      const suggestTicket = ticketFrom(
        (yield* send(new Request("https://ratstack.sh/suggest"))).body
      );

      const refused = yield* send(api("requestSwag", shirt(suggestTicket)));
      expect(refused.body).toContain(SWAG_TICKET_REFUSED);
      expect(vault.written.size).toBe(0);

      const swagTicket = yield* pageTicket(send);

      const suggested = yield* send(
        api("suggestNews", {
          reason: "A release worth covering",
          sources: ["https://example.com/release"],
          ticket: swagTicket,
        })
      );

      expect(suggested.status).not.toBe(200);
    })
);

it.effect("without swag configured the page and every tool say offline", () =>
  Effect.gen(function* offline() {
    const { send } = yield* serve({});

    const page = yield* send(new Request("https://ratstack.sh/swag"));
    expect(page.status).toBe(200);
    expect(ticketFrom(page.body)).toBe("");
    expect(page.body).toContain("offline");

    for (const [tool, input] of [
      ["swagStock", {}],
      ["requestSwag", shirt("test-ticket-1")],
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

const canary = "zz-canary-7Q2f";

const leakyBodies = (ticket: string) => [
  JSON.stringify({ ...shirt(ticket), email: 4_242_424_242 }),
  JSON.stringify({
    ...shirt(ticket),
    shipTo: { ...shirt(ticket).shipTo, name: { nested: canary } },
  }),
  JSON.stringify({ ...shirt(ticket), [`${canary}@example.test`]: canary }),
  JSON.stringify({
    ...shirt(ticket),
    shipTo: { ...shirt(ticket).shipTo, [canary]: "x" },
  }),
  `{"item":"shirt","email":"${canary}@example.test","shipTo":{"name":"${canary}`,
  JSON.stringify({
    ...shirt(ticket),
    shipTo: { ...shirt(ticket).shipTo, line1: `${canary} Street` },
  }),
];

it.effect(
  "contact details never reach a body, log, span, incident or event, whatever the caller sends",
  () =>
    Effect.gen(function* leakCheck() {
      const vault: VaultLog = { written: new Map(), writes: [], forgotten: [] };

      const exploding: ServiceFetcher = {
        fetch: () => Promise.reject(new Error(`upstream saw ${canary}`)),
      };

      const swag = yield* swagOptions(exploding, vault);
      const { observed, recorded, send } = yield* serve({ swag });

      const ticket = yield* pageTicket(send);

      for (const body of leakyBodies(ticket)) {
        const overHttp = yield* send(post("/api/requestSwag", body));
        expect(overHttp.body).not.toContain(canary);
        expect(overHttp.body).not.toContain("4242424242");

        const overMcp = yield* send(
          post(
            "/mcp",
            `{"id":"leak","jsonrpc":"2.0","method":"tools/call","params":{"_meta":${JSON.stringify(metadata)},"name":"requestSwag","arguments":${body}}}`,
            mcpHeaders("requestSwag")
          )
        );

        expect(overMcp.body).not.toContain(canary);
        expect(overMcp.body).not.toContain("4242424242");
      }

      const fresh = yield* pageTicket(send);

      const crashed = yield* send(
        api("requestSwag", {
          ...shirt(fresh),
          shipTo: { ...shirt(fresh).shipTo, line1: `${canary} Street` },
        })
      );

      expect(crashed.body).toContain(SWAG_OFFLINE);

      expect(yield* recorded).toEqual([]);

      const telemetry = yield* observed;
      expect(telemetry).not.toContain(canary);
      expect(telemetry).not.toContain("4242424242");
      expect(telemetry).not.toContain("Canary Street");
    })
);
