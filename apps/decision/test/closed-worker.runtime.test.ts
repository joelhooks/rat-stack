import { expect } from "@effect/vitest";
import { Effect } from "effect";

import DecisionWorker from "../src/decision-worker.ts";
import { bootDecisions, configured, workerd } from "./boot.ts";
import { as, bearer } from "./harness.ts";

workerd("closed").provider(
  "a Worker with no credentials serves only its health check",
  (stack) =>
    Effect.gen(function* closedWorker() {
      const { send } = yield* bootDecisions(
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local runtime boundary closes them with orDie.
        stack.deploy(DecisionWorker).pipe(Effect.orDie)
      );

      expect(yield* send("/healthz")).toEqual({
        status: 200,
        text: '{"status":"ok","service":"decision"}',
      });

      for (const headers of [
        {},
        as.person,
        as.switchboard,
        bearer("undefined"),
      ]) {
        expect((yield* send("/export", headers)).status).toBe(401);
        expect((yield* send("/ws-ticket", headers, {})).status).toBe(401);
      }
    }).pipe(Effect.scoped, configured({}))
);
