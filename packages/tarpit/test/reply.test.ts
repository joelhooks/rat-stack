import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";

import { guardedReply } from "../src/reply.ts";
import {
  ask,
  freshPorts,
  hostRequest,
  listeningDecoys,
  mount,
} from "./fixtures/host.ts";

const LIMIT = 8192;

const expectGuarded = (headers: Headers) => {
  expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(headers.get("cache-control")).toBe("no-store");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
};

const sizedReply = {
  size: Schema.Int.check(Schema.isBetween({ maximum: 12_000, minimum: 1 })),
  symbol: Schema.Literals(["a", "é", "🐀"]),
};

it.effect.prop(
  "a reply keeps its guard headers and never carries more than 8,192 bytes",
  sizedReply,
  ({ size, symbol }) =>
    Effect.gen(function* boundedReply() {
      const body = symbol.repeat(size);
      const bytes = Buffer.byteLength(body);

      const response = guardedReply({
        body,
        contentType: "application/json",
        status: 200,
      });

      const received = yield* Effect.promise(() => response.text());

      expectGuarded(response.headers);
      expect(response.status).toBe(bytes > LIMIT ? 404 : 200);
      expect(received).toBe(bytes > LIMIT ? "" : body);
    })
);

const statusFor = (size: number) =>
  guardedReply({
    body: "a".repeat(size),
    contentType: "application/json",
    status: 200,
  }).status;

it("8,192 bytes pass and one more becomes a 404", () => {
  expect([statusFor(LIMIT), statusFor(LIMIT + 1)]).toEqual([200, 404]);
});

it.effect("every decoy answers through the guard", () =>
  Effect.gen(function* everyDecoy() {
    const tarpit = yield* mount();

    for (const [method, path] of listeningDecoys) {
      const reply = yield* ask(tarpit, hostRequest(path, { method }));

      expect(reply.status, path).toBe(200);
      expect(reply.body.length, path).toBeGreaterThan(0);
      expect(Buffer.byteLength(reply.body), path).toBeLessThanOrEqual(LIMIT);
      expectGuarded(reply.headers);
    }
  }).pipe(freshPorts())
);

describe("the single reply constructor", () => {
  it.layer(NodeServices.layer)("source", (test) => {
    test.effect("only reply.ts builds a Response", () =>
      Effect.gen(function* responseBuilders() {
        const fs = yield* FileSystem.FileSystem;
        const source = new URL("../src/", import.meta.url).pathname;
        const builders: string[] = [];

        for (const file of yield* fs.readDirectory(source)) {
          const text = yield* fs.readFileString(`${source}/${file}`);

          if (/new Response\(|Response\.(?:json|redirect)\(/u.test(text)) {
            builders.push(file);
          }
        }

        expect(builders).toEqual(["reply.ts"]);
      })
    );
  });
});
