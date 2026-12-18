import { expect, it } from "@effect/vitest";
import { JOIN_NOT_OPEN } from "@rat-stack/core/join-interest";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../../src/app.js";
import { SIGNUP_UNAVAILABLE } from "../../src/interest/unavailable.js";
import { rateLimitsFrom } from "../../src/rate-limits.js";
import { swagLimitsFrom } from "../../src/swag/swag-limits.js";
import { TestSandbox } from "../test-sandbox.js";

it.effect(
  "the removed Worker refuses new cards and confirmation but still serves the workshop",
  () =>
    Effect.gen(function* checkClosedSignup() {
      const { handler, dispose } = HttpRouter.toWebHandler(
        mischiefRoutes().pipe(Layer.provide(TestSandbox))
      );

      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const call = (path: string, init?: RequestInit) =>
        Effect.promise(() =>
          handler(new Request(`https://ratstack.sh${path}`, init))
        );

      const page = yield* call("/tokenmaxx", {
        headers: { accept: "text/markdown" },
      });

      expect(page.status).toBe(200);
      const markdown = yield* Effect.promise(() => page.text());
      expect(markdown).toContain(SIGNUP_UNAVAILABLE);
      expect(markdown).not.toContain("__INTAKE_PAGE_TICKET__");
      expect(markdown).not.toContain("--ticket");

      const signup = yield* call("/api/joinInterest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentRef: "test",
          ticket: "old-ticket",
          email: "synthetic@example.test",
          consent: { contact: true },
        }),
      });

      expect(signup.status).toBe(200);
      expect(yield* Effect.promise(() => signup.json())).toMatchObject({
        message: JOIN_NOT_OPEN,
      });

      for (const path of [
        "/confirm",
        "/api/confirmInterest",
        "/tokenmaxx/confirm",
      ]) {
        expect((yield* call(path, { method: "POST" })).status).toBe(503);
      }

      expect(
        (yield* call("/api/registerInterest", { method: "POST" })).status
      ).toBe(410);
      expect((yield* call("/operator/interest")).status).toBe(404);
    })
);

it.effect(
  "swag still refuses requests denied by the shared native IP binding",
  () =>
    Effect.gen(function* checkSwagGate() {
      const keys: string[] = [];
      const allow = { limit: () => Promise.resolve({ success: true }) };

      const bindings = {
        API_PER_IP: allow,
        EXECUTE_PER_IP: allow,
        EXECUTE_GLOBAL: allow,
        INTEREST_PER_IP: {
          limit: ({ key }: { readonly key: string }) => {
            keys.push(key);

            return Promise.resolve({ success: false });
          },
        },
      };

      const rates = rateLimitsFrom(bindings);

      expect(
        yield* swagLimitsFrom(rates, Option.none()).perAddress(
          "request",
          "203.0.113.2"
        )
      ).toBe(false);
      expect(keys).toEqual(["swag-request:203.0.113.2"]);
    })
);
