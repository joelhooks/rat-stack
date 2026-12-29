import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import {
  Address,
  ParsedMessage,
  WaitResult,
  rawLimit,
  httpBurnerMailLayer,
  listAddresses,
} from "@rat-stack/burner-mail";
import { Clock, ConfigProvider, Effect, Fiber, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import BurnerMailWorker from "../src/burner-mail-worker.ts";
import { trackStorage } from "./storage.ts";

const workerd = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `burner_boot_${String(process.pid)}`,
}).test;

const a = "a".repeat(35);

const b = "b".repeat(35);

const next = "n".repeat(35);

const config = ConfigProvider.fromUnknown({
  BURNER_MAIL_CALLER_TOKENS: `first:${a},second:${b}`,
  BURNER_MAIL_CALLER_TOKENS_NEXT: `first:${next}`,
});

const decodeAddress = Schema.decodeEffect(Schema.fromJsonString(Address));

const decodeWait = Schema.decodeEffect(Schema.fromJsonString(WaitResult));

const decodeMessage = Schema.decodeEffect(Schema.fromJsonString(ParsedMessage));

const sender = "robot@example.test";

const link = "https://example.test/check?key=synthetic";

const wire = (address: string) =>
  [
    `From: ${sender}`,
    `To: ${address}`,
    "Message-ID: <test@example.test>",
    "Subject: Login verification",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="test"',
    "",
    "--test",
    "Content-Type: text/plain",
    "",
    `Your PIN is 047839. ${link}`,
    "--test",
    "Content-Type: text/html",
    "",
    `<a href="${link}">Verify</a>`,
    "--test--",
    "",
  ].join("\r\n");

workerd.provider(
  "authenticates both surfaces, receives mail through Email Routing and forgets deleted and expired mailboxes",
  (stack) =>
    Effect.gen(function* worker() {
      const inspect = yield* trackStorage;

      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases the local provider failure at deployment.
      const { url } = yield* stack
        .deploy(BurnerMailWorker)
        .pipe(
          Effect.orDie,
          Effect.provideService(ConfigProvider.ConfigProvider, config)
        );

      const root = (yield* Effect.fromNullishOr(url)).replace(/\/$/u, "");
      const http = yield* HttpClient.HttpClient;

      const send = Effect.fnUntraced(function* send(
        request: HttpClientRequest.HttpClientRequest
      ) {
        const response = yield* http.execute(request);

        return {
          status: response.status,
          text: yield* response.text,
          headers: response.headers,
        };
      });

      const post = (
        path: string,
        body: Record<
          string,
          | string
          | number
          | {
              readonly _meta: Record<string, string | Record<string, never>>;
              readonly name?: string;
              readonly arguments?: Record<string, never>;
            }
        > = {},
        token = a,
        headers: Record<string, string> = {}
      ) =>
        send(
          HttpClientRequest.post(root + path).pipe(
            HttpClientRequest.setHeaders({
              ...headers,
              authorization: `Bearer ${token}`,
            }),
            HttpClientRequest.bodyText(JSON.stringify(body), "application/json")
          )
        );

      const inbound = (address: string, append = "") =>
        send(
          HttpClientRequest.post(
            `${root}/cdn-cgi/handler/email?${new URLSearchParams({
              from: sender,
              to: address,
            }).toString()}`
          ).pipe(
            HttpClientRequest.bodyText(wire(address) + append, "message/rfc822")
          )
        );

      expect((yield* send(HttpClientRequest.get(`${root}/healthz`))).text).toBe(
        '{"status":"ok","service":"burner-mail"}'
      );

      for (const path of ["/v1/listAddresses", "/mcp"]) {
        const noAuth = yield* send(HttpClientRequest.post(root + path));
        expect(noAuth.status, noAuth.text).toBe(401);
        expect(noAuth.headers["cache-control"]).toBe("private, no-store");
        expect(noAuth.headers["x-robots-tag"]).toBe("noindex, nofollow");
        expect((yield* post(path, {}, "bad")).status).toBe(401);
      }

      const invalid = yield* post("/v1/createAddress", {
        ttlSeconds: 59,
        label: "private-invalid-input",
      });

      expect(invalid.status).toBe(400);
      expect(invalid.text).toBe('{"error":"InvalidInput"}');
      expect((yield* post("/v1/unknown")).status).toBe(404);

      const create = Effect.fnUntraced(function* create() {
        const response = yield* post("/v1/createAddress", {
          ttlSeconds: 60,
          label: "test",
        });

        expect(response.status, response.text).toBe(200);

        return yield* decodeAddress(response.text);
      });

      const expiring = yield* create();
      const address = yield* create();
      const { addressId } = address;
      const input = { addressId };
      expect((yield* post("/v1/listAddresses", {}, b)).text).toBe(
        '{"addresses":[]}'
      );
      expect((yield* post("/v1/listAddresses", {}, next)).text).toContain(
        addressId
      );

      const remote = yield* listAddresses
        .handler({})
        .pipe(Effect.provide(httpBurnerMailLayer({ baseUrl: root, token: a })));

      expect(remote.addresses.map((box) => box.addressId)).toContain(addressId);
      const unknown = `bm-${"f".repeat(32)}`;
      const refused = yield* inbound(`${unknown}@mail.invalid`);
      expect(refused.status, refused.text).toBe(400);
      expect(refused.text).toContain("Mailbox unavailable");

      const waiting = yield* post("/v1/waitForMessage", {
        addressId,
        fromContains: "Robot",
        subjectContains: "login",
      }).pipe(Effect.forkChild);

      const start = yield* Clock.currentTimeMillis;
      const received = yield* inbound(address.address);
      expect(received.status, received.text).toBe(200);
      const result = yield* decodeWait((yield* Fiber.join(waiting)).text);
      expect((yield* Clock.currentTimeMillis) - start).toBeLessThan(5000);
      expect(result.status).toBe("received");

      if (result.status !== "received") {
        return yield* Effect.die("Unexpected timeout");
      }

      const { messageId } = result.message;

      const read = yield* decodeMessage(
        (yield* post("/v1/readMessage", { addressId, messageId })).text
      );

      expect(read).toEqual(result.message);
      expect(read.text).toContain("Your PIN");
      expect(read.html).toContain("<a href");
      expect(read.links).toEqual([link]);
      expect(read.codes).toEqual(["047839"]);

      for (const op of [
        "listMessages",
        "readMessage",
        "waitForMessage",
        "deleteAddress",
      ]) {
        const other = yield* post(`/v1/${op}`, { addressId, messageId }, b);
        expect(other.status, other.text).toBe(404);
        expect(other.text).toContain("AddressNotFound");
        expect(
          (yield* post(`/v1/${op}`, { addressId: unknown, messageId })).text
        ).toBe(other.text);
      }

      const mcp = yield* post(
        "/mcp",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
        a,
        {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        }
      );

      expect(mcp.status, mcp.text).toBe(200);
      expect(mcp.text).toContain("readMessage");
      expect(
        (yield* inbound(address.address, "x".repeat(rawLimit))).text
      ).toContain("Mailbox unavailable");

      const mcpCall = yield* post(
        "/mcp",
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "listAddresses",
            arguments: {},
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
        a,
        {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "listAddresses",
        }
      );

      expect(mcpCall.text).toContain(addressId);

      for (let i = 1; i < 20; i += 1) {
        expect((yield* inbound(address.address)).status).toBe(200);
      }

      expect((yield* inbound(address.address)).text).toContain(
        "Mailbox unavailable"
      );
      const full = yield* inspect();
      expect(full.mailboxes).toContain(addressId);
      expect(full.addresses).toContain(addressId);
      expect(full.messages).toBe(20);
      expect((yield* post("/v1/deleteAddress", input)).status).toBe(200);
      expect((yield* post("/v1/listAddresses")).text).not.toContain(addressId);
      expect(
        (yield* post("/v1/readMessage", { addressId, messageId })).status
      ).toBe(404);
      expect((yield* inbound(address.address)).text).toContain(
        "Mailbox unavailable"
      );
      expect((yield* inbound(expiring.address)).status).toBe(200);
      expect(yield* inspect()).toEqual({
        addresses: [expiring.addressId],
        mailboxes: [expiring.addressId],
        messages: 1,
        alarms: 2,
      });

      for (let i = 0; i < 24; i += 1) {
        expect(
          (yield* post("/v1/createAddress", { ttlSeconds: 60 }, b)).status
        ).toBe(200);
      }

      const extra = yield* post("/v1/createAddress", { ttlSeconds: 60 }, b);
      expect(extra.status).toBe(200);
      expect((yield* post("/v1/createAddress", {}, b)).text).toContain(
        "MailboxLimitReached"
      );

      const otherAddresses = yield* listAddresses
        .handler({})
        .pipe(Effect.provide(httpBurnerMailLayer({ baseUrl: root, token: b })));

      for (const box of otherAddresses.addresses) {
        expect(
          (yield* post("/v1/deleteAddress", { addressId: box.addressId }, b))
            .status
        ).toBe(200);
      }

      const remaining = expiring.expiresAt - (yield* Clock.currentTimeMillis);

      if (remaining > 0) {
        yield* Effect.sleep(remaining);
      }

      const deadline = (yield* Clock.currentTimeMillis) + 15_000;
      let snapshot = yield* inspect();

      while (
        (snapshot.addresses.length !== 0 ||
          snapshot.mailboxes.length !== 0 ||
          snapshot.messages !== 0 ||
          snapshot.alarms !== 0) &&
        (yield* Clock.currentTimeMillis) < deadline
      ) {
        yield* Effect.sleep(200);
        snapshot = yield* inspect();
      }

      expect(
        snapshot,
        `storage did not empty within 15000ms: ${JSON.stringify(snapshot)}`
      ).toEqual({
        addresses: [],
        mailboxes: [],
        messages: 0,
        alarms: 0,
      });
      expect(
        (yield* post("/v1/listMessages", { addressId: expiring.addressId }))
          .status
      ).toBe(404);
      expect((yield* post("/v1/listAddresses")).text).toBe('{"addresses":[]}');
      expect((yield* inbound(expiring.address)).text).toContain(
        "Mailbox unavailable"
      );

      return yield* Effect.void;
    }).pipe(Effect.scoped),
  90_000
);
