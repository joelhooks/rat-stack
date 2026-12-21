import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { SurfaceId } from "@rat-stack/vendor-watch/values";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { runLiveStewardDrill } from "../src/chaos-drill.ts";
import { StewardApi } from "../src/steward-api.api.ts";
import StewardWorker from "../src/steward-worker.ts";

const { test } = Test.make({
  dev: true,
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    DomainCloudflare.providers()
  ),
  sidecar: false,
  stage: `steward_boot_${process.pid}`,
});

const token = "synthetic-bundled-steward-token";

test.provider(
  "the bundled StewardWorker cold-boots, enforces bearer auth on both models, projects to D1, and passes Rung 2 host-failover drill",
  (stack) =>
    Effect.gen(function* bootStewardWorker() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local bundled-runtime boundary closes them with orDie.
      const worker = yield* stack.deploy(StewardWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const drill = yield* runLiveStewardDrill({
        baseUrl: url,
        token: Redacted.make(token),
        drillRunId: "runtime-rung2-001",
        rung: "host-failover",
        host: "cloudflare",
        budgetRtoMs: 15_000,
      });

      expect(drill.eventsReplayed).toBeGreaterThanOrEqual(1);
      expect(drill.chaosEntries).toHaveLength(1);
      expect(drill.chaosEntries[0]?.alarmActive).toBe(false);

      const api = yield* StewardApi.clientHttp(url);

      const authOptions = {
        headers: { authorization: `Bearer ${token}` },
      };

      const receipt = yield* api.RecordSnapshot(
        SurfaceId.make("acme-mail:openapi"),
        {
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          contentSha256: "sha256-runtime-v1",
          entries: [{ key: "POST /v1/emails/bulk", signature: "v1->202" }],
          observedAt: DateTime.makeUnsafe("2026-12-21T16:00:00.000Z"),
        },
        authOptions
      );

      const changes = yield* api.VendorChanges(
        { pendingOnly: true },
        { ...authOptions, atLeast: receipt, take: 10 }
      );

      expect(changes.entries).toHaveLength(1);
      expect(changes.entries[0]?.contentSha256).toBe("sha256-runtime-v1");

      return yield* Effect.void;
    }).pipe(
      Effect.scoped,
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          STEWARD_OPERATOR_TOKEN: token,
          STEWARD_HOST: "cloudflare",
        })
      )
    )
);
