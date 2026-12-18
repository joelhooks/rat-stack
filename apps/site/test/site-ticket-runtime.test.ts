import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { HttpClient } from "effect/http";

import { deployScratch } from "../../../packages/spec/test/fixtures/scratch-deploy.js";
import SiteTicketWorker from "./fixtures/site-ticket-worker.js";

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `site_ticket_runtime_${process.pid}`,
});

test.provider(
  "without signup, swag and suggestions bind each ticket to only one submission",
  (stack) =>
    Effect.gen(function* verifySiteTickets() {
      const worker = yield* deployScratch(stack, SiteTicketWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const response = yield* HttpClient.get(url);

      expect(yield* response.json).toEqual([
        ["accepted", "accepted", "reused"],
        ["accepted", "accepted", "reused"],
      ]);
    })
);
