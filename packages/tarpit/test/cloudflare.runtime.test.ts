import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { DEFAULT_PURGE_CRON } from "../src/cloudflare.ts";
import SoloWorker from "./fixtures/solo-worker.ts";
import TarpitHostWorker, {
  HOST_DAILY_LIMIT,
  HOST_MAX_UNSETTLED,
} from "./fixtures/tarpit-host-worker.ts";

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `tarpit_runtime_${process.pid}`,
});

const Totals = Schema.Struct({
  aged: Schema.Natural,
  alarms: Schema.Natural,
  days: Schema.Natural,
  hits: Schema.Natural,
  rows: Schema.Natural,
  visitors: Schema.Natural,
});

const decodeTotals = Schema.decodeUnknownEffect(Totals);

test.provider(
  "a deployed tarpit settles hits after the reply, commits them whole, alarms once and purges on cron",
  (stack) =>
    Effect.gen(function* tarpitRuntime() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local runtime boundary closes them with orDie.
      const worker = yield* stack.deploy(TarpitHostWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const get = Effect.fnUntraced(function* get(path: string) {
        const response = yield* HttpClientRequest.get(new URL(path, url)).pipe(
          HttpClientRequest.setHeader("cf-connecting-ip", "203.0.113.9"),
          HttpClient.execute
        );

        return {
          body: yield* response.text,
          headers: response.headers,
          status: response.status,
        };
      });

      const totals = Effect.gen(function* totals() {
        const response = yield* HttpClient.get(new URL("/fixture/totals", url));

        return yield* decodeTotals(yield* response.json);
      });

      const totalsWhen = (ready: (value: typeof Totals.Type) => boolean) =>
        totals.pipe(
          Effect.repeat({
            schedule: Schedule.spaced("25 millis"),
            until: ready,
          })
        );

      yield* get("/fixture/setup");
      expect((yield* get("/")).body).toBe("host /");
      expect((yield* totals).rows).toBe(0);

      const decoy = yield* get("/.env");
      expect(decoy.status).toBe(200);
      expect(decoy.body).toMatch(/RELAY_OPS_TOKEN=ops(?:-\w{5}){4}/u);
      expect(decoy.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(decoy.headers["cache-control"]).toBe("no-store");

      expect(yield* totalsWhen(({ hits }) => hits === 1)).toMatchObject({
        alarms: 0,
        rows: 1,
        visitors: 1,
      });

      yield* get("/fixture/fail-count");
      expect((yield* get("/.env")).status).toBe(200);
      yield* get("/fixture/repair-count");
      yield* get("/.env");

      expect(yield* totalsWhen(({ hits }) => hits === 2)).toMatchObject({
        rows: 2,
        visitors: 1,
      });

      yield* Effect.repeat(get("/.env"), {
        schedule: Schedule.spaced("25 millis"),
        until: ({ status }) => status === 404,
      });

      const closed = yield* totalsWhen(({ alarms }) => alarms > 0);
      expect(closed.hits).toBe(closed.rows);
      expect(closed.hits).toBeLessThan(HOST_DAILY_LIMIT + HOST_MAX_UNSETTLED);

      const after = yield* Effect.replicateEffect(get("/.env"), 5);
      expect(after.map(({ status }) => status)).toEqual(
        Array.from({ length: 5 }, () => 404)
      );
      expect(yield* totals).toEqual({ ...closed, alarms: 1 });

      yield* get("/fixture/age");
      expect(yield* totals).toMatchObject({ aged: 1, days: 2 });

      const cron = new URL("/cdn-cgi/handler/scheduled", url);
      cron.searchParams.set("cron", DEFAULT_PURGE_CRON);
      expect((yield* HttpClient.get(cron)).status).toBe(200);

      expect(yield* totalsWhen(({ aged }) => aged === 0)).toEqual({
        ...closed,
        alarms: 1,
      });
    }).pipe(Effect.scoped),
  { timeout: 120_000 }
);

test.provider(
  "a standalone tarpit Worker serves decoys and 404s everything else",
  (stack) =>
    Effect.gen(function* soloTarpit() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local runtime boundary closes them with orDie.
      const worker = yield* stack.deploy(SoloWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const statuses = yield* Effect.forEach(
        ["/terraform.tfstate", "/.env", "/", "/v1/sys/unseal", "/mcp"],
        (path) =>
          HttpClient.get(new URL(path, url)).pipe(
            Effect.map(({ status }) => status)
          )
      );

      expect(statuses).toEqual([200, 200, 404, 404, 404]);
    }).pipe(Effect.scoped),
  { timeout: 120_000 }
);
