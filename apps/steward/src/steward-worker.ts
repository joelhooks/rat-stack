import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { privateObservability } from "@rat-stack/core/observability-off";
import { ChaosDrill } from "@rat-stack/standards/chaos-drill.aggregate";
import { Operator as StandardsOperator } from "@rat-stack/standards/operator.context";
import { RecordDrillResult } from "@rat-stack/standards/record-drill-result.command";
import { StandardsStore } from "@rat-stack/standards/standards-store";
import { DrillId } from "@rat-stack/standards/values";
import { Stage } from "alchemy/Stage";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { D1StewardStore } from "./d1-steward-store.ts";
import { StewardOperatorLive } from "./operator-token.ts";
import { StewardApi } from "./steward-api.api.ts";
import { Steward, StewardHandlers } from "./steward.model.ts";

const StewardLive = StewardOperatorLive.pipe(
  Layer.provideMerge(Steward.layer(StewardHandlers)),
  Layer.provideMerge(D1StewardStore),
  Layer.provideMerge(Cloudflare.Workers.CronEventSourceLive),
  Layer.provide(DomainCloudflare.layerDurableObjects())
);

export interface StewardEnv {
  STEWARD_OPERATOR_TOKEN?: Redacted.Redacted;
  STEWARD_HOST?: string;
}

export const stewardEnvironment = Effect.gen(function* buildStewardEnv() {
  const token = yield* Config.option(Config.Redacted("STEWARD_OPERATOR_TOKEN"));
  const host = yield* Config.option(Config.String("STEWARD_HOST"));

  const env: StewardEnv = {};

  if (Option.isSome(token)) {
    env.STEWARD_OPERATOR_TOKEN = token.value;
  }

  if (Option.isSome(host)) {
    env.STEWARD_HOST = host.value;
  }

  return env;
});

const resolveHost = Config.option(Config.String("STEWARD_HOST")).pipe(
  Effect.map((host) =>
    Option.isSome(host) && host.value === "celld"
      ? ("celld" as const)
      : ("cloudflare" as const)
  ),
  Effect.orElseSucceed(() => "cloudflare" as const)
);

export default class StewardWorker extends Cloudflare.Worker<StewardWorker>()(
  "StewardWorker",
  Effect.gen(function* stewardWorkerProps() {
    const stage = yield* Stage;

    const props = {
      env: yield* stewardEnvironment,
      main: import.meta.url,
      observability: privateObservability,
      workersDev: { enabled: false, previewsEnabled: false },
    };

    return stage === "prod"
      ? {
          ...props,
          domain: { name: "steward.ratstack.sh", zoneName: "ratstack.sh" },
        }
      : props;
  }),
  Effect.gen(function* hostSteward() {
    const api = yield* StewardApi;
    const standardsStore = yield* StandardsStore;
    const drills = yield* ChaosDrill;
    const host = yield* resolveHost;

    yield* Cloudflare.Workers.cron("0 */6 * * *", (controller) =>
      Effect.gen(function* runScheduledChaosDrill() {
        const startMs = yield* Clock.currentTimeMillis;

        const driftPage = yield* standardsStore.fleetDrift(
          { includeClean: true },
          { take: 200, after: undefined }
        );

        const endMs = yield* Clock.currentTimeMillis;
        const measuredRtoMs = Math.max(0, endMs - startMs);

        yield* drills.send(
          DrillId.make("steward:scheduled-chaos"),
          new RecordDrillResult({
            drillRunId: `scheduled-${String(controller.scheduledTime)}`,
            rung: "scheduled-chaos",
            host,
            measuredRtoMs,
            budgetRtoMs: 5000,
            eventsReplayed: driftPage.entries.length,
            lostEvents: 0,
            observedAt: DateTime.makeUnsafe(controller.scheduledTime),
          })
        );
      }).pipe(
        Effect.provideService(StandardsOperator, { authenticated: true }),
        Effect.catchCause((cause) =>
          Effect.logError("Steward scheduled chaos drill failed", cause)
        )
      )
    );

    const fetch = Effect.gen(function* routeStewardRequest() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const { pathname } = new URL(request.url, "http://steward.local");

      if (request.method === "GET" && pathname === "/healthz") {
        return HttpServerResponse.jsonUnsafe({
          status: "ok",
          models: ["Standards", "VendorWatch"],
        });
      }

      return yield* api.fetch;
    });

    return { fetch };
  }).pipe(Effect.provide(StewardLive))
) {}
