import * as Cloudflare from "@alchemy.run/cloudflare";
import { basinStream, icebergSink } from "@rat-stack/basin";
import type { CatalogMaintenance } from "@rat-stack/basin";
import { IntakeEvents, IntakeEventsUnavailable } from "@rat-stack/core/intake";
import "alchemy/Phase";
import * as RuntimeContext from "alchemy/RuntimeContext";
import { Effect, Layer } from "effect";

import { IntakeBackfill, basinIntakeEvents } from "./basin-intake-events.js";
import { INTAKE_TABLE } from "./intake-rows.js";

export { IntakeBackfill } from "./basin-intake-events.js";

export interface IntakeBasinOptions {
  readonly catalogTokenVariable?: string | undefined;
  readonly name: string;
}

export const INTAKE_CATALOG_MAINTENANCE: CatalogMaintenance = {
  compaction: { state: "enabled", targetSizeMb: "64" },
  snapshotExpiration: {
    maxSnapshotAge: "7d",
    minSnapshotsToKeep: 1,
    state: "enabled",
  },
};

export const IntakeBasin = ({
  catalogTokenVariable,
  name,
}: IntakeBasinOptions) =>
  Layer.unwrap(
    Effect.gen(function* buildIntakeBasin() {
      const { bucket, stream } = yield* basinStream(name);

      if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
        yield* icebergSink({
          bucketName: bucket.bucketName,
          catalogTokenVariable,
          maintenance: INTAKE_CATALOG_MAINTENANCE,
          name,
          streamName: stream.name,
          table: INTAKE_TABLE,
        });
      }

      const writer = yield* Cloudflare.Pipelines.WriteStream(stream);

      const { backfill, events } = basinIntakeEvents({
        send: (rows) =>
          writer.send(rows.map((row) => ({ value: row.value }))).pipe(
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Pipeline errors may carry private intake rows or provider details; the intake error stays opaque.
            Effect.mapError(() => new IntakeEventsUnavailable({})),
            Effect.provide(RuntimeContext.RuntimeContext.phantom)
          ),
      });

      return Layer.mergeAll(
        Layer.succeed(IntakeEvents, events),
        Layer.succeed(IntakeBackfill, backfill)
      );
    })
  ).pipe(Layer.provide(Cloudflare.Pipelines.WriteStreamBinding));
