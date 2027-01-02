import { expect, it } from "@effect/vitest";
import { DecisionId, PersonTap } from "@rat-stack/decision-domain/values";
import {
  ConfigProvider,
  Effect,
  Logger,
  Option,
  Redacted,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { CryptoKey, JWTPayload } from "jose";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { accessKeys } from "../src/access-jwt.ts";
import {
  decisionEnvironment,
  loadCredentials,
  noCredentials,
} from "../src/credentials.ts";
import { mintSideChatToken } from "../src/side-chat-token.ts";
import {
  access,
  as,
  bearer,
  credentials,
  draft,
  openCard,
  sideChatRef,
  startServer,
  tap,
  tokens,
} from "./harness.ts";

const upgrade = { upgrade: "websocket" };

const privateRoutes = [
  { method: "GET", path: "/ws?since=0", headers: upgrade },
  { method: "GET", path: "/ws?ticket=guessed", headers: upgrade },
  { method: "GET", path: "/ws" },
  { method: "GET", path: "/stream" },
  { method: "GET", path: "/export" },
  { method: "POST", path: "/ws-ticket" },
  { method: "POST", path: "/person" },
  { method: "POST", path: "/person/SubmitDecision" },
  { method: "QUERY", path: "/person/ListInbox" },
  { method: "POST", path: "/switchboard" },
  { method: "POST", path: "/switchboard/OpenDecision" },
  { method: "QUERY", path: "/switchboard/ListProposals" },
  { method: "POST", path: "/desk/ProposeDecision" },
  { method: "QUERY", path: "/desk/GetDecision" },
  { method: "QUERY", path: "/side-chat/GetDecision" },
  { method: "POST", path: "/healthz" },
  { method: "GET", path: "/" },
  { method: "GET", path: "/app.js" },
  { method: "GET", path: "/app.css" },
  { method: "GET", path: "/desk" },
  { method: "GET", path: "/openapi.json" },
];

const badCredentials: readonly Record<string, string>[] = [
  {},
  { authorization: "" },
  { authorization: "Bearer " },
  { authorization: `Basic ${tokens.switchboard}` },
  { authorization: tokens.switchboard },
  bearer("undefined"),
  bearer(tokens.switchboard.slice(0, -1)),
  bearer(`${tokens.switchboard}x`),
  bearer(tokens.sideChat),
  bearer(tokens.wake),
  { "cf-access-jwt-assertion": "not.a.token" },
  { cookie: `CF_Authorization=${tokens.personAction}` },
];

it.effect("answers 401 on every private route without a valid credential", () =>
  Effect.gen(function* refuseStrangers() {
    const server = yield* startServer();

    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    for (const { headers = {}, method, path } of privateRoutes) {
      for (const credential of badCredentials) {
        const answer = yield* server.send(method, path, {
          headers: { ...headers, ...credential },
        });

        expect(
          { path, credential, status: answer.status },
          `${method} ${path}`
        ).toEqual({ path, credential, status: 401 });

        expect(answer.text).not.toContain(draft.title);
      }
    }

    const health = yield* server.send("GET", "/healthz");
    expect(health.status).toBe(200);
    expect(health.text).toBe('{"status":"ok","service":"decision"}');
  }).pipe(Effect.scoped)
);

it.effect("runs the whole web desk on a Cloudflare Access sign-in", () =>
  Effect.gen(function* accessDesk() {
    const { assertion, keys } = yield* openAccess;
    const server = yield* startServer({ keys });
    const page = yield* assertion();
    const sameOrigin = { ...page, origin: "https://decision.example.test" };

    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    for (const path of ["/", "/app.js", "/app.css", "/stream?since=0"]) {
      const { status } = yield* server.send("GET", path, { headers: page });
      expect(status, path).toBe(200);
    }

    const mint = (headers: Record<string, string>) =>
      server.send("POST", "/ws-ticket", { headers, body: {} });

    const retier = (headers: Record<string, string>) =>
      server.send("POST", "/person/RetierDecision", {
        headers,
        body: { target: "card-1", input: { bucket: "someday" } },
      });

    const forged = { ...page, origin: "https://evil.example.test" };
    expect((yield* mint(forged)).status).toBe(401);
    expect((yield* retier(forged)).status).toBe(401);
    expect(server.pushed).toHaveLength(1);
    expect((yield* mint(sameOrigin)).status).toBe(201);
    expect((yield* retier(sameOrigin)).status).toBe(200);
    expect(server.pushed).toHaveLength(2);
  }).pipe(Effect.scoped)
);

it.effect("refuses everyone when no credential is configured", () =>
  Effect.gen(function* refuseEveryone() {
    const server = yield* startServer({ credentials: noCredentials });

    for (const headers of [
      as.person,
      as.switchboard,
      as.press,
      bearer(""),
      bearer("undefined"),
    ]) {
      const answer = yield* server.send("GET", "/export", { headers });
      expect(answer.status).toBe(401);
    }
  }).pipe(Effect.scoped)
);

const sideChatHeaders = Effect.fnUntraced(function* sideChatHeaders(
  decisionId: string,
  options: { readonly secret?: string; readonly threadId?: string } = {}
) {
  const token = yield* mintSideChatToken(
    Redacted.make(options.secret ?? tokens.sideChat),
    {
      decisionId: DecisionId.make(decisionId),
      threadId: options.threadId ?? sideChatRef.threadId,
    },
    60_000
  );

  return bearer(Redacted.value(token));
});

it.effect(
  "invalid command and query bodies return a private 400 before recording anything",
  () =>
    Effect.gen(function* invalidBodies() {
      const { send, pushed } = yield* startServer();
      const logs: unknown[] = [];

      const capture = Logger.layer([
        Logger.make(({ message }) => logs.push(message)),
      ]);

      const marker = "private-sample";

      for (const [prefix, name, headers] of [
        ["person", "SubmitDecision", as.person],
        ["desk", "ProposeDecision", as.press],
        ["switchboard", "OpenDecision", as.switchboard],
        ["side-chat", "GetDecision", yield* sideChatHeaders("card-1")],
      ] as const) {
        for (const [method, endpoint, body] of [
          ["POST", name, {}],
          ["POST", name, marker],
          ["POST", name, { input: marker, target: "card-1" }],
          [
            "QUERY",
            "GetDecision",
            { input: { decisionId: { [marker]: marker } } },
          ],
        ] as const) {
          const path = `/${prefix}/${endpoint}`;

          const {
            status,
            text,
            headers: responseHeaders,
          } = yield* send(method, path, {
            body,
            headers,
          }).pipe(Effect.provide(capture));

          expect(status, path).toBe(400);
          expect(responseHeaders.get("cache-control")).toBe(
            "private, no-store"
          );
          expect(responseHeaders.get("x-content-type-options")).toBe("nosniff");
          expect(responseHeaders.get("x-robots-tag")).toBe("noindex, nofollow");
          expect(text).toContain('"error":"bad-request"');
          expect(text).toContain("Nothing was recorded");
          expect(text).toContain("Fix:");
          expect(text).not.toContain("_tag");
          expect(text).not.toContain(marker);

          if (method === "QUERY") {
            expect(text).toContain("decisionId");
          }
        }
      }

      expect(pushed).toHaveLength(0);
      expect(
        logs.filter(
          (message) =>
            Array.isArray(message) && message[0] === "Invalid decision request"
        )
      ).toHaveLength(16);
      expect(JSON.stringify(logs)).not.toContain(marker);
    })
);

it.effect("invented answer keys stay out of diagnostics and the reply", () =>
  Effect.gen(function* privateKey() {
    const { send } = yield* startServer();
    const logs: unknown[] = [];
    const marker = "private-sample";
    const answer = yield* tap("card-1", { cardRevision: 1 }, "tap-1");

    const { status, text } = yield* send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: { ...answer, input: { ...answer.input, values: { [marker]: 1 } } },
    }).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => logs.push(message))])
      )
    );

    expect(status).toBe(400);
    expect(text).toContain("input.values");
    expect(text).not.toContain(marker);
    expect(JSON.stringify(logs)).toContain("input.values");
    expect(JSON.stringify(logs)).not.toContain(marker);
  })
);

it.effect("a reply encoding failure after a write returns 503", () =>
  Effect.gen(function* failedReply() {
    const { send, pushed } = yield* startServer({
      encodeSwitchboardBody: Schema.encodeUnknownEffect(Schema.String),
    });

    const { status, text } = yield* send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    expect(pushed).toMatchObject([{ event: "DecisionOpened" }]);
    expect(status, text).toBe(503);
    expect(text).toContain('"error":"unavailable"');
  })
);

it.effect("a cancelled request body is a bad request", () =>
  Effect.gen(function* unreadable() {
    const { send } = yield* startServer();

    for (const path of ["/person/SubmitDecision", "/person/GetDecision"]) {
      const result = yield* send("POST", path, {
        headers: as.person,
        body: {},
        cancelBody: true,
      });

      expect(result.status).toBe(400);
      expect(result.text).toContain("request body");
    }
  })
);

it.effect("a corrupt stored card is unavailable, not a bad request", () =>
  Effect.gen(function* corruptCard() {
    const { send, database } = yield* startServer();
    yield* send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    const list = send("POST", "/person/ListInbox", {
      headers: as.person,
      body: { input: { view: "open" } },
    });

    expect((yield* list).text).toContain("card-1");
    database.exec("UPDATE decision_cards SET record_json = '{}'");

    for (const response of [
      yield* list,
      yield* send("GET", "/export", { headers: as.person }),
    ]) {
      expect(response.status, response.text).toBe(503);
      expect(response.text).toContain('"error":"unavailable"');
    }
  })
);

const deskFiles = [
  ["/", "text/html; charset=utf-8"],
  ["/app.js", "application/javascript; charset=utf-8"],
  ["/app.css", "text/css; charset=utf-8"],
] as const;

const strictPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' wss:; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

it.effect("serves the web desk to a person and nobody else", () =>
  Effect.gen(function* personalDesk() {
    const server = yield* startServer();

    for (const [path, contentType] of deskFiles) {
      const served = yield* server.send("GET", path, { headers: as.person });
      expect(served.status, path).toBe(200);
      expect(served.headers.get("content-type")).toBe(contentType);
      expect(served.headers.get("content-security-policy")).toBe(strictPolicy);
      expect(served.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(served.headers.get("cache-control")).toBe("private, no-store");
    }

    const moved = yield* server.send("GET", "/desk", { headers: as.person });
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe("/");

    for (const headers of [
      as.switchboard,
      as.press,
      yield* sideChatHeaders("card-1"),
    ]) {
      for (const path of ["/", "/app.js", "/app.css", "/desk"]) {
        const refused = yield* server.send("GET", path, { headers });
        expect(refused.status, path).toBe(403);
        expect(refused.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      }
    }
  }).pipe(Effect.scoped)
);

it.effect("keeps each caller on its own routes", () =>
  Effect.gen(function* separatePrincipals() {
    const server = yield* startServer();

    const callers = {
      person: as.person,
      switchboard: as.switchboard,
      desk: as.press,
      "side-chat": yield* sideChatHeaders("card-1"),
    };

    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    for (const [caller, headers] of Object.entries(callers)) {
      for (const owner of Object.keys(callers)) {
        const { status } = yield* server.send(
          "QUERY",
          `/${owner}/GetDecision`,
          {
            headers,
            body: { input: { decisionId: "card-1" } },
          }
        );

        const rpc = yield* server.send("POST", `/${owner}`, { headers });

        expect({ caller, owner, status }).toEqual({
          caller,
          owner,
          status: caller === owner ? 200 : 403,
        });

        expect(rpc.status === 403, `${caller} on ${owner} rpc`).toBe(
          caller !== owner
        );
      }

      for (const [method, path] of [
        ["GET", "/export"],
        ["GET", "/stream"],
        ["POST", "/ws-ticket"],
      ] as const) {
        const { status } = yield* server.send(method, path, { headers });

        expect(status === 403, `${caller} on ${path}`).toBe(
          caller === "desk" || caller === "side-chat"
        );
      }
    }
  }).pipe(Effect.scoped)
);

it.effect("lets only a person answer or undo", () =>
  Effect.gen(function* onlyPersonAnswers() {
    const server = yield* startServer();

    const opened = yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    expect(opened.status).toBe(200);
    const [frame] = server.pushed;
    expect(frame).toMatchObject({ event: "DecisionOpened" });

    const record =
      frame !== undefined && "record" in frame ? frame.record : undefined;

    expect(record).toBeDefined();

    const answer = yield* tap("card-1", record ?? { cardRevision: 0 }, "tap-1");

    for (const headers of [
      as.switchboard,
      as.press,
      yield* sideChatHeaders("card-1"),
    ]) {
      for (const [path, body] of [
        ["SubmitDecision", answer],
        [
          "UndoDecision",
          { target: "card-1", input: { submissionKey: "tap-1" } },
        ],
      ] as const) {
        for (const surface of ["switchboard", "desk", "side-chat"]) {
          const refused = yield* server.send("POST", `/${surface}/${path}`, {
            headers,
            body,
          });

          expect([403, 404]).toContain(refused.status);
        }

        const direct = yield* server.send("POST", `/person/${path}`, {
          headers,
          body,
        });

        expect(direct.status).toBe(403);
      }
    }

    expect(server.pushed).toHaveLength(1);
    const counts = yield* server.index.counts;
    expect(counts.urgent).toBe(1);
  }).pipe(Effect.scoped)
);

it.effect("keeps a desk to its own cards and away from opening them", () =>
  Effect.gen(function* deskScope() {
    const server = yield* startServer();

    const { ownerDesk: _owner, sideChatRef: _chat, ...proposal } = draft;

    const proposed = yield* server.send("POST", "/desk/ProposeDecision", {
      headers: as.press,
      body: { target: "card-1", input: { card: proposal } },
    });

    expect(proposed.status).toBe(200);

    const read = (headers: Record<string, string>) =>
      server.send("QUERY", "/desk/GetDecision", {
        headers,
        body: { input: { decisionId: "card-1" } },
      });

    expect((yield* read(as.press)).status).toBe(200);
    const other = yield* read(as.studio);
    expect(other.status).toBe(403);
    expect(other.text).not.toContain(draft.title);

    const opened = yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.press,
      body: openCard("card-1"),
    });

    expect(opened.status).toBe(403);
    expect(server.pushed).toEqual([]);
  }).pipe(Effect.scoped)
);

it.effect(
  "binds a side-chat token to one card, one thread and its expiry",
  () =>
    Effect.gen(function* sideChatScope() {
      const server = yield* startServer();

      for (const [target, threadId] of [
        ["card-1", "side-1"],
        ["card-2", "side-2"],
      ] as const) {
        yield* server.send("POST", "/switchboard/OpenDecision", {
          headers: as.switchboard,
          body: openCard(target, {
            sideChatRef: { environmentId: "env-1", threadId },
          }),
        });
      }

      const read = Effect.fnUntraced(function* read(
        headers: Record<string, string>,
        decisionId: string
      ) {
        const { status } = yield* server.send(
          "QUERY",
          "/side-chat/GetDecision",
          {
            headers,
            body: { input: { decisionId } },
          }
        );

        return status;
      });

      const annotate = Effect.fnUntraced(function* annotate(
        headers: Record<string, string>,
        target: string
      ) {
        const { status } = yield* server.send(
          "POST",
          "/side-chat/AnnotateDecision",
          { headers, body: { target, input: { body: "A synthetic note." } } }
        );

        return status;
      });

      const own = yield* sideChatHeaders("card-1");
      expect(yield* read(own, "card-1")).toBe(200);
      expect(yield* annotate(own, "card-1")).toBe(200);
      expect(yield* read(own, "card-2")).toBe(403);
      expect(yield* annotate(own, "card-2")).toBe(403);
      expect(yield* read(own, "card-missing")).toBe(403);

      const wrongThread = yield* sideChatHeaders("card-1", {
        threadId: "side-2",
      });

      expect(yield* read(wrongThread, "card-1")).toBe(403);

      const forged = yield* sideChatHeaders("card-1", { secret: tokens.wake });
      expect(yield* read(forged, "card-1")).toBe(401);

      yield* TestClock.setTime(61_000);
      expect(yield* read(own, "card-1")).toBe(401);
    }).pipe(Effect.scoped)
);

const signSideChat = (
  payload: JWTPayload,
  { audience = "decision-side-chat", issuedAt = 0, expires = 60 } = {}
) => {
  const token = new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(audience)
    .setIssuedAt(issuedAt);

  return Effect.promise(() =>
    (expires === 0 ? token : token.setExpirationTime(expires)).sign(
      new TextEncoder().encode(tokens.sideChat)
    )
  );
};

it.effect("refuses a side-chat token that never ends or lacks its card", () =>
  Effect.gen(function* boundedSideChat() {
    const server = yield* startServer();
    const claims = { decisionId: "card-1", threadId: "side-1" };

    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    const read = Effect.fnUntraced(function* read(token: string) {
      const { status } = yield* server.send("QUERY", "/side-chat/GetDecision", {
        headers: bearer(token),
        body: { input: { decisionId: "card-1" } },
      });

      return status;
    });

    expect(yield* read(yield* signSideChat(claims))).toBe(200);

    expect(yield* read(yield* signSideChat(claims, { expires: 0 }))).toBe(401);

    expect(
      yield* read(yield* signSideChat(claims, { audience: "elsewhere" }))
    ).toBe(401);

    expect(yield* read(yield* signSideChat({ decisionId: "card-1" }))).toBe(
      401
    );

    const unsigned = `${btoa('{"alg":"none"}')}.${btoa(
      JSON.stringify({ ...claims, aud: "decision-side-chat", iat: 0, exp: 60 })
    )}.`.replaceAll("=", "");

    expect(yield* read(unsigned)).toBe(401);

    const longLived = yield* signSideChat(claims, { expires: 9_999_999 });
    yield* TestClock.setTime(90_000_000);
    expect(yield* read(longLived)).toBe(401);
  }).pipe(Effect.scoped)
);

const openAccess = Effect.gen(function* openAccess() {
  const signer = yield* Effect.promise(() => generateKeyPair("RS256"));
  const stranger = yield* Effect.promise(() => generateKeyPair("RS256"));

  const jwk = yield* Effect.promise(() => exportJWK(signer.publicKey));

  const jwks = { keys: [{ ...jwk, alg: "RS256", kid: "key-1", use: "sig" }] };
  const asked: string[] = [];

  const keys = accessKeys(access, (url) => {
    asked.push(url);

    return Promise.resolve(Response.json(jwks));
  });

  const assertion = Effect.fnUntraced(function* assertion({
    audience = access.audience,
    claims = { email: access.emails[0] },
    expires = 60,
    issuer = `https://${access.teamDomain}`,
    key = signer.privateKey,
  }: {
    readonly audience?: string;
    readonly claims?: JWTPayload;
    readonly expires?: number;
    readonly issuer?: string;
    readonly key?: CryptoKey;
  } = {}) {
    const token = yield* Effect.promise(() =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "key-1" })
        .setAudience(audience)
        .setIssuer(issuer)
        .setIssuedAt(0)
        .setExpirationTime(expires)
        .sign(key)
    );

    return { "cf-access-jwt-assertion": token };
  });

  return { asked, assertion, keys, stranger: stranger.privateKey };
});

it.effect("Access sign-in honors the tie switch on a fresh answer", () =>
  Effect.gen(function* accessTie() {
    const { keys, assertion } = yield* openAccess;
    const headers = yield* assertion();

    for (const sideChatTie of [false, true]) {
      const server = yield* startServer({
        keys,
        credentials: { ...credentials, sideChatAnswers: true, sideChatTie },
      });

      const target = "card-1";
      yield* server.send("POST", "/switchboard/OpenDecision", {
        headers: as.switchboard,
        body: openCard(target, {
          sideChatRef: undefined,
          need: "decision",
          guard: undefined,
          reversible: { value: true, why: "Restorable" },
        }),
      });
      const [frame] = server.pushed;

      const record = yield* Effect.fromNullishOr(
        frame !== undefined && "record" in frame ? frame.record : undefined
      );

      const result = yield* server.send("POST", "/person/SubmitDecision", {
        headers,
        body: {
          target,
          input: {
            tieSideChat: sideChatRef,
            cardRevision: record.cardRevision,
            contentDigest: record.contentDigest,
            values: { choice: "decline" },
            submissionKey: "access-1",
            note: "pick for me",
            provenance: PersonTap.make({
              surface: "side-chat",
              receiptId: "receipt-1",
              saidInChat: {
                threadId: sideChatRef.threadId,
                messageId: "message-1",
                delegated: true,
              },
            }),
          },
        },
      });

      if (sideChatTie) {
        expect(result.status, result.text).toBe(200);
        expect(result.text).toContain('"sideChatRef":');
      } else {
        expect(result.text).toContain("Chat ties are off");
        expect(server.pushed).toHaveLength(1);
      }
    }
  })
);

it.effect("signs in only the listed person through Cloudflare Access", () =>
  Effect.gen(function* accessSignIn() {
    const { asked, assertion, keys, stranger } = yield* openAccess;
    const server = yield* startServer({ keys });

    const read = Effect.fnUntraced(function* read(
      headers: Record<string, string>
    ) {
      const { status } = yield* server.send("QUERY", "/person/GetCounts", {
        headers,
        body: { input: {} },
      });

      return status;
    });

    const valid = yield* assertion();
    expect(yield* read(valid)).toBe(200);

    expect(asked).toEqual([
      `https://${access.teamDomain}/cdn-cgi/access/certs`,
    ]);

    expect(
      yield* read(yield* assertion({ claims: { email: "OWNER@example.test" } }))
    ).toBe(200);

    for (const refused of [
      yield* assertion({ audience: "another-application" }),
      yield* assertion({ issuer: "https://other.cloudflareaccess.com" }),
      yield* assertion({ claims: { email: "guest@example.test" } }),
      yield* assertion({ claims: { common_name: "synthetic-service-token" } }),
      yield* assertion({ expires: -1 }),
      yield* assertion({ key: stranger }),
    ]) {
      expect(yield* read(refused)).toBe(401);
    }

    const symmetric = yield* Effect.promise(() =>
      new SignJWT({ email: access.emails[0] })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(access.audience)
        .setIssuer(`https://${access.teamDomain}`)
        .setIssuedAt(0)
        .setExpirationTime(60)
        .sign(new TextEncoder().encode(tokens.sideChat))
    );

    expect(yield* read({ "cf-access-jwt-assertion": symmetric })).toBe(401);

    expect(yield* read({ ...valid, origin: "https://evil.example.test" })).toBe(
      401
    );

    expect(yield* read({ ...valid, origin: "null" })).toBe(401);

    expect(
      yield* read({ ...valid, origin: "https://decision.example.test" })
    ).toBe(200);

    expect(yield* read({ ...valid, ...bearer("wrong") })).toBe(401);
    expect(yield* read({ ...valid, ...as.switchboard })).toBe(403);

    const socket = yield* server.send("GET", "/ws?since=0", {
      headers: { ...valid, ...upgrade },
    });

    expect(socket.status).toBe(401);
    yield* TestClock.setTime(61_000);
    expect(yield* read(valid)).toBe(401);
  }).pipe(Effect.scoped)
);

it.effect("refuses an Access sign-in when its keys can't be fetched", () =>
  Effect.gen(function* keysDown() {
    const { assertion } = yield* openAccess;

    const server = yield* startServer({
      keys: accessKeys(access, () =>
        Promise.resolve(new Response("down", { status: 503 }))
      ),
    });

    const { status } = yield* server.send("GET", "/export", {
      headers: yield* assertion(),
    });

    expect(status).toBe(401);
  }).pipe(Effect.scoped)
);

const settings = {
  DECISION_PERSON_ACTION_TOKEN: tokens.personAction,
  DECISION_SWITCHBOARD_TOKEN: tokens.switchboard,
  DECISION_SIDE_CHAT_SECRET: tokens.sideChat,
  DECISION_DESK_TOKENS: `press:${tokens.press}, studio:${tokens.studio}`,
  DECISION_WAKE_HMAC_SECRET: tokens.wake,
  DECISION_WAKE_WEBHOOK_URL: "https://wake.example.test/decision",
  CF_ACCESS_AUD: access.audience,
  CF_ACCESS_TEAM_DOMAIN: access.teamDomain,
  DECISION_PERSON_EMAILS: "Owner@Example.test",
};

const withSettings = (values: Record<string, string>) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromUnknown(values)
  );

it.effect("reads every credential from its own setting", () =>
  Effect.gen(function* readSettings() {
    const loaded = yield* loadCredentials.pipe(withSettings(settings));
    expect(Option.getOrThrow(loaded.access)).toEqual(access);

    expect(
      loaded.desks.map(({ deskName, token }) => [
        deskName,
        Redacted.value(token),
      ])
    ).toEqual([
      ["press", tokens.press],
      ["studio", tokens.studio],
    ]);

    expect(
      Object.keys(
        yield* decisionEnvironment.pipe(withSettings(settings))
      ).toSorted()
    ).toEqual(Object.keys(settings).toSorted());

    const blank = yield* loadCredentials.pipe(
      withSettings({ DECISION_SWITCHBOARD_TOKEN: "  " })
    );

    expect(blank).toEqual(noCredentials);
  })
);

it.effect("accepts the old and new T3 logins only while they rotate", () =>
  Effect.gen(function* rotateLogins() {
    const next = {
      personAction: "synthetic-next-person-action-token-01",
      sideChat: "synthetic-next-side-chat-secret-00001",
    };

    const statuses = Effect.fnUntraced(function* statuses(
      values: Record<string, string>
    ) {
      const server = yield* startServer({
        credentials: yield* loadCredentials.pipe(withSettings(values)),
      });

      yield* server.send("POST", "/switchboard/OpenDecision", {
        headers: as.switchboard,
        body: openCard("card-1"),
      });

      const callers = [
        ["person", as.person],
        ["person", bearer(next.personAction)],
        ["side-chat", yield* sideChatHeaders("card-1")],
        [
          "side-chat",
          yield* sideChatHeaders("card-1", { secret: next.sideChat }),
        ],
        [
          "side-chat",
          yield* sideChatHeaders("card-1", { secret: tokens.wake }),
        ],
        ["person", bearer(next.sideChat)],
      ] as const;

      return yield* Effect.all(
        callers.map(([owner, headers]) =>
          server
            .send("QUERY", `/${owner}/GetDecision`, {
              headers,
              body: { input: { decisionId: "card-1" } },
            })
            .pipe(Effect.map(({ status }) => status))
        )
      );
    }, Effect.scoped);

    expect(yield* statuses(settings)).toEqual([200, 401, 200, 401, 401, 401]);

    expect(
      yield* statuses({
        ...settings,
        DECISION_PERSON_ACTION_TOKEN_NEXT: next.personAction,
        DECISION_SIDE_CHAT_SECRET_NEXT: next.sideChat,
      })
    ).toEqual([200, 200, 200, 200, 401, 401]);

    expect(
      yield* statuses({
        ...settings,
        DECISION_PERSON_ACTION_TOKEN: next.personAction,
        DECISION_PERSON_ACTION_TOKEN_NEXT: "",
        DECISION_SIDE_CHAT_SECRET: next.sideChat,
        DECISION_SIDE_CHAT_SECRET_NEXT: "",
      })
    ).toEqual([401, 200, 401, 200, 401, 401]);
  })
);

for (const [name, change] of Object.entries({
  "a next login already used by another role": {
    DECISION_PERSON_ACTION_TOKEN_NEXT: tokens.switchboard,
  },
  "a next login that repeats the current one": {
    DECISION_SIDE_CHAT_SECRET_NEXT: tokens.sideChat,
  },
  "a short next login": { DECISION_PERSON_ACTION_TOKEN_NEXT: "short-secret" },
  "a secret shared by two roles": {
    DECISION_SWITCHBOARD_TOKEN: tokens.personAction,
  },
  "a desk holding Switchboard's token": {
    DECISION_DESK_TOKENS: `press:${tokens.switchboard}`,
  },
  "a short secret": { DECISION_SWITCHBOARD_TOKEN: "short-secret" },
  "a desk with no name": { DECISION_DESK_TOKENS: tokens.press },
  "Access without its emails": { DECISION_PERSON_EMAILS: "" },
  "a team domain that is not Access": {
    CF_ACCESS_TEAM_DOMAIN: "evil.example.test",
  },
  "a wake URL without TLS": {
    DECISION_WAKE_WEBHOOK_URL: "http://wake.example.test/decision",
  },
  "a wake URL without its secret": { DECISION_WAKE_HMAC_SECRET: "" },
})) {
  it.effect(`stops the deploy and refuses every caller for ${name}`, () =>
    Effect.gen(function* refuseBadSettings() {
      const values = { ...settings, ...change };

      const { message } = yield* decisionEnvironment.pipe(
        withSettings(values),
        Effect.flip
      );

      expect(fenceMessage(message), message).toBeDefined();

      for (const secret of [...Object.values(tokens), "short-secret"]) {
        expect(message).not.toContain(secret);
      }

      expect(yield* loadCredentials.pipe(withSettings(values))).toEqual(
        noCredentials
      );
    })
  );
}
