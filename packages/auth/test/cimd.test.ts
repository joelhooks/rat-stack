import { expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, Fiber, Layer, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { TestClock } from "effect/testing";

import {
  canonicalClientId,
  CimdCache,
  cimdCacheLayer,
  CimdFetcher,
  cimdFetcherLayer,
  CimdFetchUnavailable,
  CimdTimeout,
  resolveCimd,
} from "../src/cimd.js";

const clientId = "https://client.example/metadata";

const metadata = {
  client_id: clientId,
  client_name: "Example",
  redirect_uris: [
    "https://client.example/callback",
    "http://127.0.0.1:8731/return",
    "example.client:/return",
  ],
  grant_types: ["authorization_code"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  scope: "read write",
  jwks_uri: "https://client.example/keys",
};

const options = { freshTtlMs: 100, maxStaleMs: 500, maxEntries: 2 };

const cacheWith = (fetch: CimdFetcher["Service"]["fetch"]) =>
  cimdCacheLayer(options).pipe(
    Layer.provide(Layer.succeed(CimdFetcher, CimdFetcher.of({ fetch }))),
    Layer.provide(Layer.succeed(CimdTimeout, Duration.millis(50)))
  );

const outage = Effect.fail(new CimdFetchUnavailable({ reason: "network" }));

const afterSuccess = (next: Effect.Effect<Response, CimdFetchUnavailable>) => {
  let calls = 0;

  return cacheWith(
    Effect.fn("test.fetch")(function* fetch(request) {
      expect(request.redirect).toBe("manual");
      calls += 1;

      if (calls === 1) {
        return Response.json(metadata);
      }

      return yield* next;
    })
  );
};

const withTransport = (transport: typeof FetchHttpClient.Fetch.Service) =>
  cimdCacheLayer(options).pipe(
    Layer.provide(cimdFetcherLayer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, transport))
  );

it.effect(
  "canonicalizes once and serves the same validated metadata until fresh TTL expires",
  () => {
    const requests: Request[] = [];

    const transport: typeof FetchHttpClient.Fetch.Service = (input) => {
      requests.push(new Request(input));

      return Promise.resolve(Response.json(metadata));
    };

    return Effect.gen(function* freshCache() {
      const fetchedAtMs = yield* Clock.currentTimeMillis;

      const first = yield* resolveCimd(
        "HTTPS://CLIENT.EXAMPLE:443/a/../metadata"
      );

      expect(first).toEqual({ metadata, provenance: "fresh", fetchedAtMs });
      expect(Object.isFrozen(first.metadata.redirect_uris)).toBe(true);
      yield* TestClock.adjust(99);
      expect(yield* resolveCimd(clientId)).toEqual(first);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        url: clientId,
        redirect: "manual",
        credentials: "omit",
      });
      yield* TestClock.adjust(1);
      expect(yield* resolveCimd(clientId)).toEqual({
        ...first,
        fetchedAtMs: fetchedAtMs + 100,
      });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(withTransport(transport)));
  }
);

it.effect("maps a rejected transport promise to a network outage", () =>
  Effect.gen(function* networkFailure() {
    expect(yield* Effect.flip(resolveCimd(clientId))).toEqual(
      new CimdFetchUnavailable({ reason: "network" })
    );
  }).pipe(
    Effect.provide(
      withTransport(() => Promise.reject(new TypeError("Connection failed")))
    )
  )
);

const statusResponse = (status: number) =>
  Effect.sync(() => new Response(null, { status }));

for (const [name, next] of [
  ["network", outage],
  ["429", statusResponse(429)],
  ["500", statusResponse(500)],
  ["503", statusResponse(503)],
] as const) {
  it.effect(
    `serves last-known-good on ${name} only for the same key and within max stale TTL`,
    () =>
      Effect.gen(function* transient() {
        const first = yield* resolveCimd(clientId);
        yield* TestClock.adjust(120);
        expect(yield* resolveCimd(clientId)).toEqual({
          ...first,
          provenance: "lastKnownGood",
          staleForMs: 20,
        });
        expect(
          yield* Effect.flip(resolveCimd(`${clientId}?other`))
        ).toHaveProperty("_tag", "CimdFetchUnavailable");
        yield* TestClock.adjust(480);
        expect(yield* Effect.flip(resolveCimd(clientId))).toHaveProperty(
          "_tag",
          "CimdFetchUnavailable"
        );
      }).pipe(Effect.provide(afterSuccess(next)))
  );
}

for (const [name, next] of [
  ["waiting for headers", Effect.never],
  [
    "reading the body",
    Effect.sync(() => new Response(new ReadableStream<Uint8Array>())),
  ],
] as const) {
  it.effect(`charges time spent ${name} against the stale budget`, () =>
    Effect.gen(function* timeout() {
      const first = yield* resolveCimd(clientId);
      yield* TestClock.adjust(100);
      const pending = yield* Effect.forkChild(resolveCimd(clientId));
      yield* TestClock.adjust(50);
      expect(yield* Fiber.join(pending)).toEqual({
        ...first,
        provenance: "lastKnownGood",
        staleForMs: 50,
      });
      yield* TestClock.adjust(420);

      const expired = yield* Effect.forkChild(
        Effect.flip(resolveCimd(clientId))
      );

      yield* TestClock.adjust(50);
      expect(yield* Fiber.join(expired)).toEqual(
        new CimdFetchUnavailable({ reason: "timeout" })
      );
    }).pipe(Effect.provide(afterSuccess(next)))
  );
}

const invalidDocuments = [
  ["malformed JSON", new Response("{")],
  ["non-UTF8", new Response(new Uint8Array([255]))],
  ["missing client name", Response.json({ ...metadata, client_name: null })],
  ["empty redirect list", Response.json({ ...metadata, redirect_uris: [] })],
  [
    "relative redirect",
    Response.json({ ...metadata, redirect_uris: ["/bad"] }),
  ],
  [
    "invalid grants",
    Response.json({ ...metadata, grant_types: "authorization_code" }),
  ],
  [
    "inline redirect",
    Response.json({ ...metadata, redirect_uris: ["data:text/plain,bad"] }),
  ],
  ["invalid scope", Response.json({ ...metadata, scope: ["read"] })],
  ["invalid key URL", Response.json({ ...metadata, jwks_uri: "invalid" })],
  [
    "wrong client",
    Response.json({ ...metadata, client_id: `${clientId}/other` }),
  ],
  [
    "noncanonical client",
    Response.json({
      ...metadata,
      client_id: "https://CLIENT.example/metadata",
    }),
  ],
  [
    "declared oversize",
    new Response("{}", { headers: { "content-length": "65537" } }),
  ],
  ["400", new Response(null, { status: 400 })],
  ["404", new Response(null, { status: 404 })],
] as const;

const permanentFailure = (
  response: Response,
  tag: "CimdMetadataInvalid" | "CimdUrlRefused"
) =>
  Effect.gen(function* permanent() {
    yield* resolveCimd(clientId);
    yield* TestClock.adjust(110);
    expect(yield* Effect.flip(resolveCimd(clientId))).toHaveProperty(
      "_tag",
      tag
    );
    const cache = yield* CimdCache;
    expect(yield* cache.size).toBe(0);
  }).pipe(Effect.provide(afterSuccess(Effect.succeed(response))));

for (const [name, response] of invalidDocuments) {
  it.effect(`discards stale metadata on ${name}`, () =>
    permanentFailure(response, "CimdMetadataInvalid")
  );
}

it.effect(
  "stops reading an unterminated stream at the first byte over the cap",
  () => {
    let cancelled = false;

    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(65_536));
          controller.enqueue(new Uint8Array(1));
        },
        cancel() {
          cancelled = true;
        },
      })
    );

    return Effect.gen(function* oversized() {
      yield* permanentFailure(response, "CimdMetadataInvalid");
      expect(cancelled).toBe(true);
    });
  }
);

for (const status of [300, 301, 302, 303, 304, 307, 308, 399]) {
  it.effect(
    `refuses ${status} without following or serving stale metadata`,
    () =>
      permanentFailure(
        new Response(null, {
          status,
          headers: { location: `${clientId}/elsewhere` },
        }),
        "CimdUrlRefused"
      )
  );
}

it.effect("refuses an opaque redirect even without its HTTP status", () =>
  permanentFailure(
    Object.defineProperty(Response.error(), "type", {
      value: "opaqueredirect",
    }),
    "CimdUrlRefused"
  )
);

const deniedHosts = [
  "localhost",
  "a.localhost",
  "localhost.",
  "printer.local",
  "server.internal",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.packet.net",
  "metadata.tencentyun.com",
  "169.254.169.254",
  "10.0.0.1",
  "127.0.0.1",
  "127.1",
  "0x7f000001",
  "2130706433",
  "0177.0.0.1",
  "[::1]",
  "[::ffff:127.0.0.1]",
  "[fe80::1%25eth0]",
  "8.8.8.8",
  "[2001:db8::1]",
  "metadata",
  "example.home.arpa",
];

it.effect("rejects disallowed URLs before cache lookup or transport", () => {
  let requests = 0;

  return Effect.gen(function* refused() {
    yield* resolveCimd(clientId);

    for (const url of [
      ...deniedHosts.map((host) => `https://${host}/metadata`),
      "http://client.example/metadata",
      "https://client.example",
      "https://client.example/?a=b",
      "https://client.example/dir/..",
      "https://client.example//",
      "https://user:pass@client.example/metadata",
      "https://@client.example/metadata",
      `${clientId}#`,
      `${clientId}#section`,
    ]) {
      expect(yield* Effect.flip(resolveCimd(url))).toHaveProperty(
        "_tag",
        "CimdUrlRefused"
      );
    }

    expect(requests).toBe(1);
  }).pipe(
    Effect.provide(
      cacheWith(() =>
        Effect.sync(() => {
          requests += 1;

          return Response.json(metadata);
        })
      )
    )
  );
});

it.effect.prop(
  "refuses generated private names, IP encodings, schemes, credentials and fragments",
  {
    value: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_294_967_295 }))
    ),
  },
  ({ value }) =>
    Effect.gen(function* adversarial() {
      const path = `client-${value}.example/doc`;

      for (const url of [
        `http://${path}`,
        `ftp://${path}`,
        `https://user${value}@${path}`,
        `https://${path}#${value}`,
        `https://${value}/doc`,
        `https://0x${value.toString(16)}/doc`,
        `https://0${value.toString(8)}/doc`,
        `https://[::${(value % 65_536).toString(16)}]/doc`,
        `https://127.0.0.${value % 256}/doc`,
        ...["localhost", "local", "internal"].map(
          (suffix) => `https://client-${value}.${suffix}./doc`
        ),
      ]) {
        expect(yield* Effect.flip(canonicalClientId(url))).toHaveProperty(
          "_tag",
          "CimdUrlRefused"
        );
      }
    })
);

it.effect(
  "evicts the oldest entry while retaining fresh hits at capacity",
  () => {
    const requests: string[] = [];

    return Effect.gen(function* eviction() {
      const cache = yield* CimdCache;

      for (const key of ["a", "b", "c", "b", "a"]) {
        yield* resolveCimd(`${clientId}/${key}`);
        expect(yield* cache.size).toBeLessThanOrEqual(options.maxEntries);
      }

      expect(requests).toEqual(
        ["a", "b", "c", "a"].map((key) => `${clientId}/${key}`)
      );
    }).pipe(
      Effect.provide(
        cacheWith((request) =>
          Effect.sync(() => {
            requests.push(request.url);

            return Response.json({ ...metadata, client_id: request.url });
          })
        )
      )
    );
  }
);
