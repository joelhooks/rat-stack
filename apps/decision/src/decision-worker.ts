import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { privateObservability } from "@rat-stack/core/observability-off";
import {
  DecisionDomain,
  DecisionDomainHandlers,
} from "@rat-stack/decision-domain/decision-domain.model";
import { Stage } from "alchemy/Stage";
import { Effect, Layer } from "effect";

import {
  decisionEnvironment,
  loadCredentials,
  personNotesEnabled,
} from "./credentials.ts";
import { D1InboxStore } from "./d1-inbox-store.ts";
import { deadlineSweep } from "./deadline-sweep.ts";
import { decisionApis } from "./decision-apis.ts";
import { hubClient, InboxFeedLive } from "./hub-client.ts";
import { InboxArchive } from "./inbox-sql.ts";
import { Principals, RequireDecisionActorLive } from "./principals.ts";
import { decisionRoutes } from "./routes.ts";
import { bundledWebDesk } from "./web-desk.ts";
import { wakeDeliveryFor } from "./webhook-wake-delivery.ts";

export const decisionHost = "decision.ratcode.app";

const DecisionLive = Layer.unwrap(
  loadCredentials.pipe(
    Effect.map((credentials) =>
      RequireDecisionActorLive.pipe(
        Layer.provideMerge(Principals.from(credentials)),
        Layer.provideMerge(DecisionDomain.layer(DecisionDomainHandlers)),
        Layer.provideMerge(D1InboxStore),
        Layer.provide(wakeDeliveryFor(credentials.wake)),
        Layer.provide(InboxFeedLive),
        Layer.provideMerge(Cloudflare.Workers.CronEventSourceLive),
        Layer.provide(DomainCloudflare.layerDurableObjects())
      )
    )
  )
);

export default class DecisionWorker extends Cloudflare.Worker<DecisionWorker>()(
  "DecisionWorker",
  Effect.gen(function* decisionWorkerProps() {
    const props = {
      env: yield* decisionEnvironment.pipe(
        Effect.catchTag("InvalidCredentials", Effect.die)
      ),
      main: import.meta.url,
      observability: privateObservability,
      workersDev: { enabled: false, previewsEnabled: false },
    };

    return (yield* Stage) === "prod"
      ? { ...props, domain: { name: decisionHost, zoneName: "ratcode.app" } }
      : props;
  }),
  Effect.gen(function* hostDecisions() {
    const sweep = yield* deadlineSweep;

    yield* Cloudflare.Workers.cron("* * * * *", () =>
      sweep().pipe(
        Effect.catchCause(() =>
          Effect.logError("The deadline sweep failed; the next one retries")
        )
      )
    );

    return {
      fetch: decisionRoutes({
        apis: yield* decisionApis,
        archive: yield* InboxArchive,
        hub: yield* hubClient,
        principals: yield* Principals,
        personNotes: yield* personNotesEnabled,
        webDesk: bundledWebDesk,
      }),
    };
  }).pipe(Effect.provide(DecisionLive))
) {}
