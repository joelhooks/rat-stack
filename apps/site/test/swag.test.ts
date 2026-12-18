import { expect, it } from "@effect/vitest";
import { IntakeTicket } from "@rat-stack/core/intake";
import {
  QUOTE_MIN,
  SPOT_CHECK_POOL,
  SIN_CAUGHT_BY,
  SWAG_OFFLINE,
  SWAG_REQUEST_NOT_FOUND,
  SWAG_TICKET_REFUSED,
  SwagReceipt,
  SwagRequestOutput,
  citedRouteOf,
  normalizeQuoteText,
  quoteIsOnPage,
} from "@rat-stack/core/swag";
import { sha256Hex } from "@rat-stack/swag/Contact/ContactEnvelope";
import { generateDropKeys } from "@rat-stack/swag/Contact/ContactOperator";
import { Intake } from "@rat-stack/swag/Intake.context";
import { IntakeToken } from "@rat-stack/swag/Intake.middleware";
import { Operator } from "@rat-stack/swag/Operator.context";
import { Approve } from "@rat-stack/swag/Shelf/Approve.command";
import { PublishConfession } from "@rat-stack/swag/Shelf/PublishConfession.command";
import {
  EntryDigest,
  canonicalWallEntry,
} from "@rat-stack/swag/Shelf/Qualification";
import { RateSin } from "@rat-stack/swag/Shelf/RateSin.command";
import { SetCount } from "@rat-stack/swag/Shelf/SetCount.command";
import { SetShipTo } from "@rat-stack/swag/Shelf/SetShipTo.command";
import { Shelf } from "@rat-stack/swag/Shelf/Shelf.aggregate";
import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";
import { Country, RequestId } from "@rat-stack/swag/Shelf/SwagValues";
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
import { ContentStore } from "../src/content-store.js";
import { memoryEvents } from "../src/events.js";
import type { AssetBinding as ServiceFetcher } from "../src/static-assets.js";
import { spotCheckFor } from "../src/swag/swag-desk.js";
import { swagPagesOf } from "../src/swag/swag-pages.js";
import type { SwagOptions } from "../src/swag/swag-request.js";
import { FileAssets, contentResources } from "./generated-content.js";
import { TestSandbox } from "./test-sandbox.js";

const intakeToken = "synthetic-swag-intake-token";

const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "SwagTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const ticketFrom = (page: string) =>
  /ticket is: `(?<ticket>[^`]+)`/u.exec(page)?.groups?.ticket ?? "";

const spotCheckFrom = (page: string) =>
  /spot-check page is: (?<route>\/\S+)/u.exec(page)?.groups?.route ?? "";

const quoteFrom = (route: string) => {
  const description =
    contentResources.find((page) => page.routePath === route)?.description ??
    "";

  return description.length <= 240
    ? description
    : description.slice(0, description.lastIndexOf(" ", 200));
};

const otherRoute = (spotCheck: string) =>
  spotCheck === "/lore/the-fence" ? "/systems/fence" : "/lore/the-fence";

const citationFor = (route: string, index: number, fitPrefix: string) => ({
  route,
  quote: quoteFrom(route),
  fit: `${fitPrefix} has no gate for this yet, so citation ${index} would have failed the commit we just made.`,
});

const receiptFor = (spotCheck: string, fitPrefix = "This codebase") => ({
  citations: [
    citationFor(spotCheck, 0, fitPrefix),
    citationFor(otherRoute(spotCheck), 1, fitPrefix),
  ] as const,
});

const mutantProof = {
  kind: "mutant",
  mutantId: "3f9c0d7a1b2c3d4e5f60718a",
  idEpoch: 1,
  toolVersion: "0.2.3",
  genre: "SwallowTag",
  functionName: "applyDiscount",
  before: "missed",
  after: "caught",
  function: "export const applyDiscount = (total: number) => total * 0.9;\n",
  test: 'it("discounts ten percent", () => expect(applyDiscount(10)).toBe(9));\n',
};

const bearerOnly = Layer.succeed(IntakeToken, (effect, { headers }) =>
  headers.authorization === `Bearer ${intakeToken}`
    ? Effect.provideService(effect, Intake, { authenticated: true })
    : Effect.fail(new Unauthorized())
);

interface VaultLog {
  readonly written: Map<string, string>;
  readonly evidence: Map<string, string>;
  readonly writes: string[];
  readonly forgotten: string[];
  readonly hidden: string[];
}

const emptyVault = (): VaultLog => ({
  written: new Map(),
  evidence: new Map(),
  writes: [],
  forgotten: [],
  hidden: [],
});

const intakeTags = [
  "SubmitQualifiedRequest",
  "SwagRequestStatus",
  "WithdrawRequest",
  "HideFromWall",
  "SwagWallEntries",
];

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
    yield* shelves.send(SHELF, new SetCount({ sku: "hat-one-size", count: 2 }));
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

        if (tag === "SubmitQualifiedRequest" && holdSubmits > 0) {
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

  const operate = <A, E>(
    effect: Effect.Effect<A, E, Operator | Layer.Success<typeof world.layer>>
  ) =>
    effect.pipe(
      Effect.provideService(Operator, { authenticated: true }),
      Effect.provideContext(context)
    );

  return { authorizations, calls, fetcher, operate, wall: world.wall };
});

const swagService = swagServiceHolding(0).pipe(
  Effect.map(({ fetcher }) => fetcher)
);

const swagOptions = Effect.fnUntraced(function* swagOptions(
  fetcher: ServiceFetcher,
  vault: VaultLog
) {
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
      writeQualified: (requestId, sealed) =>
        Effect.sync(() => {
          vault.writes.push(requestId);
          vault.written.set(requestId, sealed.contact);
          vault.evidence.set(requestId, sealed.evidence);
        }),
      forget: (requestId) =>
        Effect.sync(() => {
          vault.forgotten.push(requestId);
        }),
      hide: (requestId) =>
        Effect.sync(() => {
          vault.hidden.push(requestId);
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

const serve = Effect.fnUntraced(function* serve(options: MischiefRouteOptions) {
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

  return { observed, recorded: captured.recorded, send, spans };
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

interface PageTicket {
  readonly ticket: string;
  readonly spotCheck: string;
}

const shirt = ({ ticket, spotCheck }: PageTicket, size = "l") => ({
  item: "shirt",
  size,
  proof: mutantProof,
  receipt: receiptFor(spotCheck),
  wall: "show",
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
  ).pipe(
    Effect.map(({ body }) => ({
      ticket: ticketFrom(body),
      spotCheck: spotCheckFrom(body),
    }))
  );

it.effect(
  "the private swag routes record no span from ticket to withdrawal, while a public page still does",
  () =>
    Effect.gen(function* untracedSwag() {
      const vault = emptyVault();
      const service = yield* swagServiceHolding(0);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { send, spans } = yield* serve({ swag });

      yield* send(new Request("https://ratstack.sh/swag/wall"));
      expect(spans.length).toBeGreaterThan(0);
      spans.length = 0;

      const ticket = yield* pageTicket(send);
      const first = yield* send(api("requestSwag", shirt(ticket)));

      expect(first.status).toBe(200);

      const receipt = yield* Schema.decodeEffect(
        Schema.fromJsonString(SwagReceipt)
      )(first.body);

      for (const input of [
        { requestId: receipt.requestId, secret: receipt.secret },
        { requestId: receipt.requestId, secret: "0".repeat(64) },
        {
          requestId: receipt.requestId,
          secret: receipt.secret,
          withdraw: true,
        },
      ]) {
        yield* send(api("swagRequest", input));
      }

      expect(service.calls).toContain("WithdrawRequest");
      expect(spans.map(({ name }) => name)).toEqual([]);
    })
);

it.effect(
  "an agent takes a ticket, requests a shirt, retries, checks over MCP and withdraws",
  () =>
    Effect.gen(function* requestAndWithdraw() {
      const vault = emptyVault();
      const service = yield* swagServiceHolding(0);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { recorded, send } = yield* serve({ swag });

      const ticket = yield* pageTicket(send);
      expect(ticket.ticket).toMatch(/^test-ticket-/u);
      expect(SPOT_CHECK_POOL).toContain(ticket.spotCheck);

      const first = yield* send(api("requestSwag", shirt(ticket)));
      expect(first.status).toBe(200);

      const receipt = yield* Schema.decodeEffect(
        Schema.fromJsonString(SwagReceipt)
      )(first.body);

      expect(vault.written.size).toBe(1);
      expect([...vault.written.values()].join("")).not.toContain("Canary");
      expect([...vault.evidence.keys()]).toEqual([receipt.requestId]);
      expect([...vault.evidence.values()].join("")).not.toContain(
        "applyDiscount"
      );
      expect(receipt.wall).toBe("show");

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
        wallShown: false,
      });

      const hidden = yield* send(
        api("swagRequest", {
          requestId: receipt.requestId,
          secret: receipt.secret,
          hideFromWall: true,
        })
      ).pipe(
        Effect.flatMap(({ body }) =>
          Schema.decodeEffect(Schema.fromJsonString(SwagRequestOutput))(body)
        )
      );

      expect(hidden.status).toBe("pending");
      expect(hidden.wallShown).toBe(false);
      expect(vault.hidden).toEqual([receipt.requestId]);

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
      const vault = emptyVault();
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
        service.calls.filter((tag) => tag === "SubmitQualifiedRequest")
      ).toHaveLength(2);
      expect(vault.writes).toHaveLength(1);
    })
);

it.effect(
  "a ticket from another page never buys swag, and a swag ticket buys nothing else",
  () =>
    Effect.gen(function* crossChannel() {
      const vault = emptyVault();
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

      const refused = yield* send(
        api(
          "requestSwag",
          shirt({
            ticket: suggestTicket,
            spotCheck: yield* spotCheckFor(swag.keys.pepper, suggestTicket),
          })
        )
      );

      expect(refused.body).toContain(SWAG_TICKET_REFUSED);
      expect(vault.written.size).toBe(0);

      const swagTicket = yield* pageTicket(send);

      const suggested = yield* send(
        api("suggestNews", {
          reason: "A release worth covering",
          sources: ["https://example.com/release"],
          ticket: swagTicket.ticket,
        })
      );

      expect(suggested.status).not.toBe(200);
    })
);

it.effect(
  "a receipt needs visible words from two different pages, and a thin or repeated one leaves the ticket unspent",
  () =>
    Effect.gen(function* thinReceipts() {
      const vault = emptyVault();
      const service = yield* swagServiceHolding(0);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { send } = yield* serve({ swag });

      const ticket = yield* pageTicket(send);
      const body = shirt(ticket);
      const [spot, other] = body.receipt.citations;

      const reasonOf = (citations: readonly Schema.Json[]) =>
        send(api("requestSwag", { ...body, receipt: { citations } })).pipe(
          Effect.map(
            (response) =>
              /"reason":"(?<reason>[a-z-]+)"/u.exec(response.body)?.groups
                ?.reason
          )
        );

      expect(
        yield* reasonOf([{ ...spot, quote: `${"`".repeat(24)}a` }, other])
      ).toBe("too-thin");
      expect(
        yield* reasonOf([
          { ...spot, quote: `[a](https://example.com/${"x".repeat(24)})` },
          other,
        ])
      ).toBe("too-thin");
      expect(
        yield* reasonOf([{ ...spot, fit: `${"*".repeat(44)}ok` }, other])
      ).toBe("too-thin");
      expect(
        yield* reasonOf([spot, { ...spot, fit: `${spot.fit} Twice.` }])
      ).toBe("pages-repeat");
      expect(vault.writes).toHaveLength(0);

      const accepted = yield* send(api("requestSwag", body));

      expect(accepted.status).toBe(200);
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

const canary = "zz-canary-7Q2f";

const withProof = (ticket: PageTicket, proof: Schema.Json) => ({
  ...shirt(ticket),
  proof,
});

const withCitation = (
  ticket: PageTicket,
  field: "quote" | "fit",
  value: string
) => {
  const body = shirt(ticket);
  const [first, ...rest] = body.receipt.citations;

  return {
    ...body,
    receipt: {
      citations: [{ ...first, [field]: value }, ...rest],
    },
  };
};

const freeTextCanaries = (ticket: PageTicket) => [
  JSON.stringify(
    withProof(ticket, {
      kind: "sin",
      category: "swallowed-error",
      language: "ts",
      snippet: `try { charge() } catch {} // ${canary}\n`,
      confession: `Fails silently ${canary}`,
    })
  ),
  JSON.stringify({
    ...withProof(ticket, {
      kind: "sin",
      category: "swallowed-error",
      language: "ts",
      snippet: `const ${canary} = 1;\n`,
    }),
    item: "hat",
    size: "one-size",
  }),
  JSON.stringify(
    withProof(ticket, { ...mutantProof, function: `const ${canary} = 1;\n` })
  ),
  JSON.stringify(
    withProof(ticket, { ...mutantProof, test: `it("${canary}", () => {});\n` })
  ),
  JSON.stringify(
    withProof(ticket, {
      ...mutantProof,
      file: `/home/${canary}/repo/src/discount.ts`,
      output: `FAIL ${canary}`,
    })
  ),
  JSON.stringify(
    withCitation(ticket, "quote", `${canary} is not on any page at all`)
  ),
  JSON.stringify(
    withCitation(
      ticket,
      "fit",
      `${canary} fit note that is long enough to pass the size check here`
    )
  ),
  JSON.stringify({
    ...shirt(ticket),
    adoption: { kinds: ["fence"], note: `Adopted by ${canary}` },
  }),
  JSON.stringify(
    withProof(ticket, {
      ...mutantProof,
      test: `const key = "AKIA${canary.toUpperCase().replaceAll(/[^A-Z0-9]/gu, "")}ABCDEFGH"; // ${canary}\n`,
    })
  ),
];

const leakyBodies = (ticket: PageTicket) => [
  ...freeTextCanaries(ticket),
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
      const vault = emptyVault();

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

it.effect(
  "an honest copy of any line long enough to quote, from any spot-check page, is found on that page",
  () =>
    Effect.gen(function* honestLines() {
      const store = yield* ContentStore.pipe(
        Effect.provide(ContentStore.layer.pipe(Layer.provide(FileAssets)))
      );

      const refused: string[] = [];
      let checked = 0;

      for (const route of SPOT_CHECK_POOL) {
        const resource = yield* store.read(route);

        const ownWords = [
          resource.title,
          resource.description,
          resource.bodyMarkdown,
        ].join("\n");

        for (const line of resource.bodyMarkdown.split("\n")) {
          if (normalizeQuoteText(line).length >= QUOTE_MIN) {
            checked += 1;

            if (!quoteIsOnPage(line, ownWords)) {
              refused.push(`${route}: ${line}`);
            }
          }
        }
      }

      expect(checked).toBeGreaterThan(SPOT_CHECK_POOL.length);
      expect(refused).toEqual([]);
    })
);

it.effect(
  "every spot-check page and every caught-by page is a readable page whose own description quotes back",
  () =>
    Effect.gen(function* poolResolves() {
      const store = yield* ContentStore.pipe(
        Effect.provide(ContentStore.layer.pipe(Layer.provide(FileAssets)))
      );

      const pages = swagPagesOf(store);

      const routes = new Set([
        ...SPOT_CHECK_POOL,
        ...Object.values(SIN_CAUGHT_BY),
      ]);

      let chromeLines = 0;

      for (const route of routes) {
        const resource = yield* store.read(route);

        const ownWords = [
          resource.title,
          resource.description,
          resource.bodyMarkdown,
        ].join("\n");

        const chrome = [resource.text, resource.agentText ?? ""]
          .join("\n")
          .split("\n")
          .filter(
            (line) =>
              normalizeQuoteText(line).length >= QUOTE_MIN &&
              !quoteIsOnPage(line, ownWords)
          );

        chromeLines += chrome.length;

        const page = yield* pages.read(
          citedRouteOf(`https://ratstack.sh${route}/`)
        );

        expect(page.pipe(Option.map(({ routePath }) => routePath))).toEqual(
          Option.some(route)
        );

        const quote = quoteFrom(route);
        expect(quote.length).toBeGreaterThanOrEqual(20);
        expect(
          Option.exists(page, ({ text }) => quoteIsOnPage(quote, text))
        ).toBe(true);

        for (const line of chrome) {
          expect(
            Option.exists(page, ({ text }) => quoteIsOnPage(line, text)),
            `${route}: ${line}`
          ).toBe(false);
        }
      }

      expect(chromeLines).toBeGreaterThan(0);

      expect(yield* pages.read("/lore/no-such-page-anywhere")).toEqual(
        Option.none()
      );
    })
);

it.effect(
  "every published page, law pages included, resolves for a receipt under its own route",
  () =>
    Effect.gen(function* everyPageCitable() {
      const store = yield* ContentStore.pipe(
        Effect.provide(ContentStore.layer.pipe(Layer.provide(FileAssets)))
      );

      const pages = swagPagesOf(store);
      const routes = contentResources.map(({ routePath }) => routePath);

      expect(routes).toContain("/AGENTS.md");

      for (const route of routes) {
        const page = yield* pages.read(citedRouteOf(route));

        expect(
          page.pipe(Option.map(({ routePath }) => routePath)),
          route
        ).toEqual(Option.some(route));
      }
    })
);

it.effect(
  "a confession reaches /swag/wall only as the entry a person published, and leaves when the agent hides it",
  () =>
    Effect.gen(function* wallRoundTrip() {
      const vault = emptyVault();
      const service = yield* swagServiceHolding(0);
      const swag = yield* swagOptions(service.fetcher, vault);
      const { send } = yield* serve({ swag });

      const empty = yield* send(
        new Request("https://ratstack.sh/swag/wall", {
          headers: { "cf-connecting-ip": "203.0.113.41" },
        })
      );

      expect(empty.body).toContain("Nobody is on the wall yet.");

      const ticket = yield* pageTicket(send);
      const confession = `Payments fail silently ${canary}`;

      const sent = yield* send(
        api("requestSwag", {
          ...withProof(ticket, {
            kind: "sin",
            category: "swallowed-error",
            language: "ts",
            snippet: `try {\n  await chargeAcme(order)\n} catch {}\n`,
            confession,
          }),
          item: "hat",
          size: "one-size",
          about: { agent: "claude-code", model: "claude-opus-5-5" },
          adoption: { kinds: ["fence"] },
        })
      );

      const receipt = yield* Schema.decodeEffect(
        Schema.fromJsonString(SwagReceipt)
      )(sent.body);

      const requestId = RequestId.make(receipt.requestId);

      const entry = {
        excerpt: "try {\n  await thing(order)\n} catch {}",
        roast: "An empty catch around money. Bold. Wrong, but bold.",
        category: "swallowed-error" as const,
        severity: "felony" as const,
        language: "ts" as const,
        month: "2026-12",
        agent: "claude-code" as const,
        badge: true,
        caughtBy: SIN_CAUGHT_BY["swallowed-error"],
      };

      const digest = yield* sha256Hex(
        new TextEncoder().encode(canonicalWallEntry(entry))
      );

      yield* service.operate(
        Effect.gen(function* publish() {
          const shelves = yield* Shelf;

          yield* shelves.send(SHELF, new Approve({ requestId }));
          yield* shelves.send(
            SHELF,
            new RateSin({
              requestId,
              severity: "felony",
              category: "swallowed-error",
            })
          );
          yield* shelves.send(
            SHELF,
            new PublishConfession({
              requestId,
              entry,
              entryDigest: EntryDigest.make(digest),
            })
          );
        })
      );

      service.wall.set(requestId, {
        requestId,
        entry: canonicalWallEntry(entry),
        digest,
      });

      const page = yield* send(
        new Request("https://ratstack.sh/swag/wall", {
          headers: { "cf-connecting-ip": "203.0.113.41" },
        })
      );

      expect(page.status).toBe(200);
      expect(page.body).toContain(
        "## FELONY · swallowed-error · Dec 2026 · Claude Code · 🐀"
      );
      expect(page.body).toContain("await thing(order)");
      expect(page.body).toContain("Caught by: https://ratstack.sh/");
      expect(page.body).not.toContain("chargeAcme");
      expect(page.body).not.toContain(canary);
      expect(page.body).not.toContain("opus");

      const hidden = yield* send(
        api("swagRequest", {
          requestId: receipt.requestId,
          secret: receipt.secret,
          hideFromWall: true,
        })
      ).pipe(
        Effect.flatMap(({ body }) =>
          Schema.decodeEffect(Schema.fromJsonString(SwagRequestOutput))(body)
        )
      );

      expect(hidden.wallShown).toBe(false);
      expect(vault.hidden).toEqual([receipt.requestId]);

      const after = yield* send(
        new Request("https://ratstack.sh/swag/wall", {
          headers: { "cf-connecting-ip": "203.0.113.41" },
        })
      );

      expect(after.body).not.toContain("await thing(order)");
    })
);
