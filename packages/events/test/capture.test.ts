import { describe, expect, it } from "@effect/vitest";
import {
  EventSink,
  EventSinkError,
  RawEventSchema,
} from "@rat-stack/core/event-sink";
import type { IdentityMode, RawEvent } from "@rat-stack/core/event-sink";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import { Effect, Layer, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as Cookies from "effect/http/Cookies";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { TestClock } from "effect/testing";

import {
  RequestBodySchema,
  UNCAPTURED_MCP_TOOLS,
  UNCAPTURED_PATHS,
  VISITOR_COOKIE,
  VisitorSalt,
  saltedHash,
  withEventCapture,
} from "../src/index.js";
import { EventSinkMemory, memoryEventsLayer } from "../src/memory.js";
import { queryPairs, word } from "./arbitraries.js";

const Exchange = Schema.Struct({
  html: Schema.Boolean,
  method: Schema.Literals(["GET", "POST"]),
  mode: Schema.Literals(["daily", "persistent"]),
  status: Schema.Literals([200, 201, 302, 404, 410, 422, 500]),
  withCookie: Schema.Boolean,
});

const exchange = Arbitrary.all({
  email: word.pipe(Arbitrary.map((local) => `${local}@example.test`)),
  path: Arbitrary.array(word, { maxLength: 4 }),
  query: queryPairs,
  scenario: Arbitrary.schema(Exchange),
  text: word,
});

type Generated =
  typeof exchange extends Arbitrary.Arbitrary<infer A> ? A : never;

const existingCookie = "0199a3b2-6f1e-7c3d-8a4b-1c2d3e4f5a6b";

const edgeCf = {
  asOrganization: "Example Networks",
  asn: 64_500,
  city: "Warszawa",
  colo: "WAW",
  continent: "EU",
  country: "PL",
  isEUCountry: "1",
  latitude: "52.22977",
  longitude: "21.01178",
  metroCode: "8675309",
  postalCode: "00-950",
  region: "Mazovia",
  regionCode: "14",
  timezone: "Europe/Warsaw",
} as const;

const withCf = (request: Request) =>
  Object.defineProperty(request, "cf", { value: edgeCf });

const requestFor = (generated: Generated, cf = false) => {
  const query = new URLSearchParams(generated.query).toString();

  const headers = new Headers({
    accept: generated.scenario.html ? "text/html" : "text/markdown",
    "cf-connecting-ip": "203.0.113.7",
    "cf-ipcountry": "AU",
    host: "ratstack.sh",
    "user-agent": "property-test",
  });

  if (generated.scenario.withCookie) {
    headers.set("cookie", `${VISITOR_COOKIE}=${existingCookie}`);
  }

  const web = new Request(
    `https://ratstack.sh/${generated.path.join("/")}${query === "" ? "" : `?${query}`}`,
    generated.scenario.method === "POST"
      ? {
          body: new URLSearchParams({ email: generated.email }).toString(),
          headers,
          method: "POST",
        }
      : { headers, method: "GET" }
  );

  return HttpServerRequest.fromWeb(cf ? withCf(web) : web);
};

const appFor = (generated: Generated) =>
  Effect.succeed(
    HttpServerResponse.text(generated.text, {
      contentType: generated.scenario.html
        ? "text/html; charset=utf-8"
        : "text/markdown; charset=utf-8",
      status: generated.scenario.status,
    })
  );

const capture = (mode: IdentityMode, captureCity = false) =>
  withEventCapture({
    captureCity,
    identityMode: mode,
    runInBackground: (effect) => effect,
  });

const respond = (generated: Generated, cf = false, captureCity = false) =>
  capture(
    generated.scenario.mode,
    captureCity
  )(appFor(generated)).pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      requestFor(generated, cf)
    )
  );

const onlyEvent = (events: readonly RawEvent[]) =>
  events.length === 1 && events[0] !== undefined
    ? Effect.succeed(events[0])
    : Effect.die(new Error(`expected one event, got ${events.length}`));

const failingSink = Layer.mergeAll(
  Layer.succeed(EventSink, {
    send: Effect.fn("EventSink.send")(() =>
      Effect.fail(new EventSinkError({ cause: new Error("stream down") }))
    ),
  }),
  Layer.succeed(VisitorSalt, { salt: Effect.succeed("property-salt") })
);

describe("request capture", () => {
  it.effect.prop(
    "every response is recorded once, unchanged, and without the request body",
    { generated: exchange },
    ({ generated }) =>
      Effect.gen(function* recordOnce() {
        const response = yield* respond(generated);
        const events = yield* (yield* EventSinkMemory).events;

        expect(response.status).toBe(generated.scenario.status);
        expect(events).toHaveLength(1);

        const event = yield* onlyEvent(events);

        const encoded = JSON.stringify(
          yield* Schema.encodeEffect(RawEventSchema)(event)
        );

        const body = yield* Schema.decodeUnknownEffect(RequestBodySchema)(
          event.body
        );

        expect(encoded).not.toContain(generated.email);
        expect(encoded).not.toContain("203.0.113.7");
        expect(body.status).toBe(generated.scenario.status);
        expect(body.method).toBe(generated.scenario.method);
        expect(body.path).toBe(`/${generated.path.join("/")}`);
        expect(event.identityMode).toBe(generated.scenario.mode);
        expect(event.server.region).toBeUndefined();
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "a swag request passes through unchanged and records no event",
    {
      generated: exchange,
      path: Arbitrary.schema(Schema.Literals([...UNCAPTURED_PATHS])),
    },
    ({ generated, path }) =>
      Effect.gen(function* skipPrivatePath() {
        const routed = {
          ...generated,
          path: path.split("/").filter((segment) => segment.length > 0),
        };

        const response = yield* respond(routed);

        expect(response.status).toBe(generated.scenario.status);
        expect(response.headers["set-cookie"]).toBeUndefined();
        expect(yield* (yield* EventSinkMemory).events).toEqual([]);
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "an MCP call to a swag tool records nothing, and any other MCP tool still records one event",
    {
      generated: exchange,
      swag: Arbitrary.schema(Schema.Literals([...UNCAPTURED_MCP_TOOLS])),
      other: Arbitrary.schema(
        Schema.Literals(["search", "read", "joinInterest"])
      ),
    },
    ({ generated, other, swag }) => {
      const call = (tool: string) =>
        capture(generated.scenario.mode)(appFor(generated)).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://ratstack.sh/mcp", {
                body: "{}",
                headers: {
                  "cf-connecting-ip": "203.0.113.7",
                  "content-type": "application/json",
                  "mcp-method": "tools/call",
                  "mcp-name": tool,
                },
                method: "POST",
              })
            )
          )
        );

      return Effect.gen(function* skipSwagMcp() {
        yield* call(swag);
        expect(yield* (yield* EventSinkMemory).events).toEqual([]);

        yield* call(other);
        expect(yield* (yield* EventSinkMemory).events).toHaveLength(1);
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")));
    }
  );

  it.effect.prop(
    "geography comes from request.cf; coordinates, postal and metro code never land, and city only with the switch",
    { captureCity: Arbitrary.schema(Schema.Boolean), generated: exchange },
    ({ captureCity, generated }) =>
      Effect.gen(function* recordGeo() {
        yield* respond(generated, true, captureCity);

        const event = yield* onlyEvent(yield* (yield* EventSinkMemory).events);

        const encoded = JSON.stringify(
          yield* Schema.encodeEffect(RawEventSchema)(event)
        );

        expect(event.server).toMatchObject({
          asOrganization: "Example Networks",
          asn: 64_500,
          colo: "WAW",
          continent: "EU",
          country: "AU",
          isEUCountry: true,
          region: "Mazovia",
          regionCode: "14",
          timezone: "Europe/Warsaw",
        });

        for (const precise of [
          edgeCf.latitude,
          edgeCf.longitude,
          edgeCf.postalCode,
          edgeCf.metroCode,
        ]) {
          expect(encoded).not.toContain(precise);
        }

        expect(encoded.includes(edgeCf.city)).toBe(captureCity);
        expect(event.server.city).toBe(captureCity ? edgeCf.city : undefined);
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "the visitor cookie is issued only to persistent HTML visitors who lack one",
    { generated: exchange },
    ({ generated }) =>
      Effect.gen(function* issueCookie() {
        const response = yield* respond(generated);
        const event = yield* onlyEvent(yield* (yield* EventSinkMemory).events);

        // @effect-diagnostics-next-line unstableApiUsage:off -- Use the response cookie lookup that respects the 4.2 collection shape.
        const issued = Cookies.get(response.cookies, VISITOR_COOKIE);

        const shouldIssue =
          generated.scenario.mode === "persistent" &&
          generated.scenario.html &&
          !generated.scenario.withCookie;

        expect(Option.isSome(issued)).toBe(shouldIssue);

        if (Option.isSome(issued)) {
          expect(issued.value.value).toBe(event.anonymousId);
          expect(issued.value.options?.httpOnly).toBe(true);
        }

        if (
          generated.scenario.mode === "persistent" &&
          generated.scenario.withCookie
        ) {
          expect(event.anonymousId).toBe(existingCookie);
        }
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "an unsubscribe token in the t query key never lands in an event",
    {
      generated: exchange,
      key: Arbitrary.schema(Schema.Literals(["t", "T"])),
      token: word.pipe(Arbitrary.map((suffix) => `Z9Q${suffix}`)),
    },
    ({ generated, key, token }) =>
      Effect.gen(function* dropToken() {
        yield* respond({
          ...generated,
          query: [...generated.query, [key, token]],
        });

        const event = yield* onlyEvent(yield* (yield* EventSinkMemory).events);

        const body = yield* Schema.decodeUnknownEffect(RequestBodySchema)(
          event.body
        );

        expect(body.query).not.toHaveProperty(key);
        expect(JSON.stringify(event)).not.toContain(token);
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "a private id in the address or the referrer never lands in an event",
    {
      generated: exchange,
      secret: Arbitrary.schema(
        Schema.Literals([
          "ada@example.test",
          "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          "dGhpc0lzQVRva2VuMTIz",
        ])
      ),
    },
    ({ generated, secret }) =>
      Effect.gen(function* maskPath() {
        yield* respond({ ...generated, path: ["orders", secret, "edit"] });

        const event = yield* onlyEvent(yield* (yield* EventSinkMemory).events);

        const body = yield* Schema.decodeUnknownEffect(RequestBodySchema)(
          event.body
        );

        expect(body.path).toMatch(/^\/orders\/:(?:email|id)\/edit$/u);
        expect(JSON.stringify(event)).not.toContain(secret);
      }).pipe(Effect.provide(memoryEventsLayer("property-salt")))
  );

  it.effect.prop(
    "a failing sink never changes the response",
    { generated: exchange },
    ({ generated }) =>
      Effect.gen(function* sinkDown() {
        const response = yield* respond(generated);

        expect(response.status).toBe(generated.scenario.status);
      }).pipe(Effect.provide(failingSink))
  );

  const dayMillis = 86_400_000;

  const ipHashOnDay = Effect.fnUntraced(function* ipHashOnDay(
    generated: Generated,
    dayNumber: number,
    hour: number
  ) {
    yield* TestClock.setTime(dayNumber * dayMillis + hour * 3_600_000);
    yield* respond(generated);

    const events = yield* (yield* EventSinkMemory).events;
    const event = events.at(-1);

    return event?.server.ipHash;
  });

  it.effect.prop(
    "daily mode rotates the IP hash with the day and persistent mode keeps it",
    {
      dayNumber: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 30_000, minimum: 1 }))
      ),
      generated: exchange,
      laterDays: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 400, minimum: 1 }))
      ),
      sameDayHours: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 11, minimum: 0 }))
      ),
    },
    ({ dayNumber, generated, laterDays, sameDayHours }) =>
      Effect.gen(function* rotate() {
        const first = yield* ipHashOnDay(generated, dayNumber, 0);

        const sameDay = yield* ipHashOnDay(
          generated,
          dayNumber,
          sameDayHours + 12
        );

        const later = yield* ipHashOnDay(generated, dayNumber + laterDays, 0);

        expect(first).toBeDefined();
        expect(sameDay).toBeDefined();
        expect(later).toBeDefined();
        expect(sameDay).toBe(first);

        const permanent = yield* saltedHash("property-salt", [
          "ip",
          "203.0.113.7",
        ]);

        if (generated.scenario.mode === "daily") {
          expect(later).not.toBe(first);
          expect([first, later]).not.toContain(permanent);
        } else {
          expect(later).toBe(first);
        }
      }).pipe(
        Effect.provide(
          Layer.merge(memoryEventsLayer("property-salt"), webCryptoLayer)
        )
      )
  );
});
