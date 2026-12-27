import { expect, it } from "@effect/vitest";
import {
  BurnerCaller,
  BurnerMail,
  MemoryInbox,
  createAddress,
  memoryBurnerMailLayer,
  rawLimit,
  readMessage,
  waitForMessage,
} from "@rat-stack/burner-mail";
import { Cause, Effect, Exit, Logger, Predicate, Tracer } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { receiveEmail } from "../src/email.ts";
import { serve } from "../src/routes.ts";

const canaries = [
  "sender-canary@example.test",
  "subject-canary",
  "body-canary",
  "https://example.test/canary",
  "49137289",
];

const body =
  "From: sender-canary@example.test\r\nSubject: subject-canary\r\n\r\nbody-canary https://example.test/canary OTP 49137289";

const envelope = (
  to: string,
  content: string,
  reject: (reason: string) => Effect.Effect<void>
) => {
  const bytes = new TextEncoder().encode(content);

  return {
    to,
    bodySize: bytes.length,
    body: new Blob([bytes]).stream(),
    setReject: reject,
  };
};

it.effect(
  "keeps canaries out of logs, complete span exits and refusals, including storage and rejection defects",
  () =>
    Effect.gen(function* privacy() {
      const spans: Tracer.NativeSpan[] = [];
      const logs: string[] = [];

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const logger = Logger.make(({ message, cause }) => {
        logs.push(JSON.stringify(message) + Cause.pretty(cause));
      });

      const rejected: string[] = [];

      const reject = (reason: string) =>
        Effect.sync(() => {
          rejected.push(reason);
        });

      const output = yield* Effect.gen(function* drive() {
        const { address, addressId } = yield* createAddress.handler({
          label: "subject-canary",
        });

        const directory = yield* MemoryInbox;
        const receive = receiveEmail(directory, "mail.invalid");

        yield* receive(envelope(address, body, reject));
        const result = yield* waitForMessage.handler({ addressId });

        if (result.status !== "received") {
          return yield* Effect.die("Expected delivery");
        }

        const { messageId } = result.message;
        const message = yield* readMessage.handler({ addressId, messageId });

        for (const value of canaries) {
          expect(JSON.stringify(message)).toContain(value);
        }

        const unknown = `bm-${"c".repeat(32)}@mail.invalid`;
        yield* receive(envelope(unknown, body, reject));
        yield* receive(envelope(`${address}x`, body, reject));
        yield* receive(envelope("malformed", body, reject));
        yield* receive({
          ...envelope(address, body, reject),
          bodySize: rawLimit + 1,
        });
        yield* receive(envelope(address, "body-canary", reject));
        const defect = () => Effect.die(new Error(`${address} ${body}`));
        yield* receiveEmail(
          { ...directory, mailbox: defect },
          "mail.invalid"
        )(envelope(address, body, reject));
        yield* receive(envelope(unknown, body, defect));
        const store = yield* BurnerMail;

        const request = () =>
          HttpServerRequest.fromWeb(
            new Request("https://mail.invalid/v1/readMessage", {
              method: "POST",
              body: JSON.stringify({ addressId, messageId }),
              headers: { "content-type": "application/json" },
            })
          );

        const errors: string[] = [];

        for (const [expected, handler] of [
          [404, serve(store, () => Effect.succeed({ callerId: "stranger" }))],
          [
            503,
            serve({ ...store, readMessage: defect }, () =>
              Effect.succeed({ callerId: "self" })
            ),
          ],
          [401, serve(store, () => Effect.succeed(null))],
        ] as const) {
          const response = yield* handler.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              request()
            ),
            Effect.scoped
          );

          expect(response.status).toBe(expected);
          errors.push(
            yield* Effect.promise(() =>
              HttpServerResponse.toWeb(response).text()
            )
          );
        }

        for (const failure of [false, true]) {
          const mcp = HttpServerRequest.fromWeb(
            new Request("https://mail.invalid/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "tools/call",
                "mcp-name": "readMessage",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "readMessage",
                  arguments: { addressId, messageId },
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                  },
                },
              }),
            })
          );

          const resultText = yield* serve(
            failure ? { ...store, readMessage: defect } : store,
            () => Effect.succeed({ callerId: "self" })
          ).pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, mcp),
            Effect.flatMap((response) =>
              Effect.promise(() => HttpServerResponse.toWeb(response).text())
            ),
            Effect.scoped
          );

          if (failure) {
            expect(resultText).toContain('"isError":true');
            errors.push(resultText);
          } else {
            expect(resultText).toContain("body-canary");
          }
        }

        return { address, addressId, errors };
      }).pipe(
        Effect.provideService(BurnerCaller, { callerId: "self" }),
        Effect.provide([memoryBurnerMailLayer(), Logger.layer([logger])]),
        Effect.provideService(Tracer.Tracer, tracer)
      );

      expect(rejected).toEqual(
        Array.from({ length: 6 }, () => "Mailbox unavailable")
      );
      expect(spans.map((span) => span.name)).toEqual(
        expect.arrayContaining([
          "BurnerMail.createAddress",
          "BurnerMail.receive",
          "BurnerMail.readMessage",
          "BurnerMail.waitForMessage",
        ])
      );
      expect(
        spans.filter(
          (span) =>
            span.name === "BurnerMail.receive" &&
            Predicate.isTagged(span.status, "Ended") &&
            Exit.isFailure(span.status.exit)
        )
      ).toHaveLength(7);

      const { address, addressId, errors } = output;

      const records = spans.map((span) => ({
        name: span.name,
        attributes: Object.fromEntries(span.attributes),
        events: span.events,
        links: span.links,
        status: Predicate.isTagged(span.status, "Ended")
          ? Exit.match(span.status.exit, {
              onSuccess: (value) => value,
              onFailure: Cause.pretty,
            })
          : "open",
      }));

      expect(
        logs.map(
          (line) => /"reason":"(?<reason>\w+)"/u.exec(line)?.groups?.reason
        )
      ).toEqual([
        "received",
        "unavailable",
        "unavailable",
        "unavailable",
        "oversized",
        "malformed",
        "storage",
        "reject",
        "unavailable",
      ]);
      const captured = JSON.stringify({ logs, records, errors });

      for (const value of [address, addressId, ...canaries]) {
        expect(captured).not.toContain(value);
      }
    })
);
