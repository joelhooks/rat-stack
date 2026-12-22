import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { tarpit, tarpitLedger } from "../../src/cloudflare.ts";

export const HOST_DAILY_LIMIT = 8;

export const HOST_MAX_UNSETTLED = 4;

const statements = new Map([
  [
    "/fixture/fail-count",
    [
      "create trigger planted_count_fault before update on tarpit_day begin select raise(abort, 'planted count fault'); end",
    ],
  ],
  [
    "/fixture/age",
    [
      "insert into tarpit_hit select 'aged', day - 31, at - 31 * 86400000, decoy, stage, outcome, visitor, visitor_salt, address_trust, planted_kind, planted_nonce, returned from tarpit_hit limit 1",
      "insert into tarpit_day (day, hits) select day - 31, 1 from tarpit_day limit 1",
    ],
  ],
  ["/fixture/repair-count", ["drop trigger planted_count_fault"]],
  [
    "/fixture/setup",
    ["create table fixture_alarm (day integer, hits integer)"],
  ],
]);

const TOTALS =
  "select (select count(*) from tarpit_hit) as rows, (select coalesce(sum(hits), 0) from tarpit_day) as hits, (select count(*) from fixture_alarm) as alarms, (select count(distinct visitor) from tarpit_hit) as visitors, (select count(*) from tarpit_hit where id = 'aged') as aged, (select count(*) from tarpit_day) as days";

export default class TarpitHostWorker extends Cloudflare.Worker<TarpitHostWorker>()(
  "TarpitHostWorker",
  { dev: { port: 0 }, main: import.meta.url },
  Effect.gen(function* tarpitHostWorker() {
    const database = yield* Cloudflare.D1.QueryDatabase(yield* tarpitLedger());

    const protect = yield* tarpit({
      dailyLimit: HOST_DAILY_LIMIT,
      maxUnsettled: HOST_MAX_UNSETTLED,
      onAlarm: Effect.fnUntraced(function* onAlarm(day, hits) {
        yield* database
          .prepare("insert into fixture_alarm values (?, ?)")
          .bind(day, hits)
          .run()
          .pipe(Effect.provide(RuntimeContext.phantom));
      }),
      routes: { exact: ["/"], prefixes: ["/fixture/"] },
      stage: "game",
    }).pipe(Effect.orDie);

    const host = Effect.gen(function* hostApp() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const { pathname } = new URL(request.url, "http://host.invalid");

      if (pathname === "/fixture/totals") {
        return HttpServerResponse.jsonUnsafe(
          yield* database.prepare(TOTALS).first()
        );
      }

      for (const sql of statements.get(pathname) ?? []) {
        yield* database.prepare(sql).run();
      }

      return HttpServerResponse.text(`host ${pathname}`);
    });

    return { fetch: protect(host) };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding))
) {}
