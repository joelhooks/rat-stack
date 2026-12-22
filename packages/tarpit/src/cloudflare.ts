// @effect-diagnostics-next-line nodeBuiltinImport:off -- This synchronous deploy prop must not require an additional Worker runtime service.
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { Random } from "alchemy/Random";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Option, Schema } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { DEFAULT_DAILY_LIMIT, DailyBudget } from "./budget.ts";
import { CrawlerVerifier, warnStaleCrawlerRanges } from "./crawler.ts";
import type { HostRoutes } from "./decoys.ts";
import { protectHttpApp } from "./http-app.ts";
import { CanaryHmacKey } from "./key.ts";
import { purgeLedger, sqlEventSink } from "./ledger-sql.ts";
import type { LedgerRow, LedgerSql } from "./ledger-sql.ts";
import { LedgerUnavailable } from "./ledger-unavailable.ts";
import type {
  CloudflareTarpitOptions,
  TarpitWorkerOptions,
} from "./options.ts";
import { CanaryEventSink } from "./ports.ts";
import { mountTarpit, webCryptoLayer } from "./tarpit.ts";
import { DailyVisitorSalt } from "./visitor.ts";

export type {
  CloudflareTarpitOptions,
  TarpitWorkerOptions,
} from "./options.ts";

export const DEFAULT_TARPIT_ID = "Tarpit";

export const DEFAULT_PURGE_CRON = "17 3 * * *";

const migrationDirectory = () =>
  path.relative(
    process.cwd(),
    fileURLToPath(new URL("../migrations/", import.meta.url))
  );

export const tarpitLedger = (id: string = DEFAULT_TARPIT_ID) =>
  Cloudflare.D1.Database(
    `${id}Ledger`,
    Effect.sync(() => ({ migrations: migrationDirectory() }))
  );

const LedgerRows: Schema.Codec<readonly LedgerRow[]> = Schema.Array(
  Schema.Record(Schema.String, Schema.Json)
);

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(LedgerRows));

const d1LedgerSql = Effect.fnUntraced(function* d1LedgerSql(id: string) {
  const client = yield* Cloudflare.D1.QueryDatabase(yield* tarpitLedger(id));

  return {
    batch: Effect.fn("TarpitLedger.batch")(
      function* batch(operation, statements) {
        const results = yield* client
          .batch(
            statements.map(({ parameters, sql }) =>
              client.prepare(sql).bind(...parameters)
            )
          )
          .pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.catchCause((cause) =>
              Effect.fail(new LedgerUnavailable({ cause, operation }))
            )
          );

        return yield* decodeRows(results.map((result) => result.results)).pipe(
          Effect.mapError(
            (cause) => new LedgerUnavailable({ cause, operation })
          )
        );
      }
    ),
  } satisfies LedgerSql;
});

const logAlarm = (day: number, hits: number) =>
  Effect.logWarning(
    `The tarpit reached its daily limit with ${hits} hits on epoch day ${day}. Isolates that see this count answer 404 until the next UTC day. Fix: read \`tarpit_hit\` for that day, or lower \`stage\` to \`observe\`.`
  );

export const tarpit = Effect.fn("Tarpit.cloudflare")(
  function* tarpit({
    dailyLimit = DEFAULT_DAILY_LIMIT,
    id = DEFAULT_TARPIT_ID,
    maxUnsettled,
    onAlarm = logAlarm,
    purgeCron = DEFAULT_PURGE_CRON,
    visitorSalt = DailyVisitorSalt.randomDaily.pipe(
      Layer.provide(webCryptoLayer)
    ),
    ...options
  }: CloudflareTarpitOptions) {
    const secret = yield* Random(`${id}HmacKey`);
    const text = yield* secret.text;
    const sql = yield* d1LedgerSql(id);

    yield* Cloudflare.Workers.cron(purgeCron, () =>
      warnStaleCrawlerRanges().pipe(Effect.andThen(purgeLedger(sql)))
    );

    const mounted = yield* mountTarpit(options).pipe(
      Effect.provide(
        Layer.mergeAll(
          CanaryHmacKey.fromHexEffect(
            text.pipe(Effect.provide(RuntimeContext.phantom))
          ),
          CrawlerVerifier.bundled,
          DailyBudget.isolate({ dailyLimit, maxUnsettled }),
          Layer.succeed(
            CanaryEventSink,
            sqlEventSink(sql, { alarmAt: dailyLimit, onAlarm })
          ),
          visitorSalt,
          webCryptoLayer
        )
      )
    );

    return protectHttpApp(mounted, {
      clientFacts: (request) => ({
        address: Option.fromUndefinedOr(request.headers["cf-connecting-ip"]),
        addressTrust: "trusted",
        forwarded: [],
      }),
      inBackground: Effect.fnUntraced(function* inBackground(
        effect: Effect.Effect<void>
      ) {
        const execution = yield* Cloudflare.WorkerExecutionContext;

        yield* execution.waitUntil(effect);
      }),
    });
  },
  Effect.provide(
    Layer.merge(
      Cloudflare.Workers.CronEventSourceLive,
      Cloudflare.D1.QueryDatabaseBinding
    )
  )
);

const privateObservability = {
  enabled: true,
  logs: { enabled: true, invocationLogs: false },
  traces: { enabled: false },
};

const noHostRoutes: HostRoutes = { exact: [], prefixes: [] };

export const defineTarpitWorker = ({
  id = DEFAULT_TARPIT_ID,
  main,
  ...options
}: TarpitWorkerOptions) =>
  Cloudflare.Worker(
    `${id}Worker`,
    { main, observability: privateObservability },
    Effect.gen(function* hostTarpit() {
      const protect = yield* tarpit({
        ...options,
        id,
        routes: noHostRoutes,
      }).pipe(Effect.orDie);

      return {
        fetch: protect(
          Effect.succeed(HttpServerResponse.empty({ status: 404 }))
        ),
      };
    })
  );
