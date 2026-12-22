import { expect, it } from "@effect/vitest";
import { JOIN_NOT_OPEN } from "@rat-stack/core/join-interest";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../../src/app.js";
import { intakeAdapter } from "../../src/intake-live.js";
import { SIGNUP_UNAVAILABLE } from "../../src/interest/unavailable.js";
import { TestSandbox } from "../test-sandbox.js";

it.effect(
  "without the live intake adapter the site offers no ticket and refuses applications",
  () =>
    Effect.gen(function* checkRemovedIntake() {
      expect(Option.isNone(intakeAdapter)).toBe(true);

      const { handler, dispose } = HttpRouter.toWebHandler(
        mischiefRoutes().pipe(Layer.provide(TestSandbox)),
        { disableLogger: true }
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
      expect(yield* Effect.promise(() => page.text())).toContain(
        SIGNUP_UNAVAILABLE
      );

      const signup = yield* call("/api/joinInterest", {
        body: JSON.stringify({
          agentRef: "test",
          consent: { contact: true },
          email: "synthetic@example.test",
          ticket: "old-ticket",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(yield* Effect.promise(() => signup.json())).toMatchObject({
        message: JOIN_NOT_OPEN,
      });
    }).pipe(Effect.scoped)
);
