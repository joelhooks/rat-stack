import * as Cloudflare from "@alchemy.run/cloudflare";
import { basinStream, icebergSink } from "@rat-stack/basin";
import type { CatalogMaintenance } from "@rat-stack/basin";
import {
  EventSink,
  EventSinkError,
  RawEventSchema,
} from "@rat-stack/core/event-sink";
import type { RawEvent } from "@rat-stack/core/event-sink";
import "alchemy/Phase";
import { Random } from "alchemy/Random";
import { retain } from "alchemy/RemovalPolicy";
import * as RuntimeContext from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import { Effect, Layer, Redacted, Schema } from "effect";
import { identity } from "effect/Function";

import { VisitorSalt } from "./visitor-salt.js";

export interface BasinOptions {
  readonly id: string;
}

export const EVENTS_TABLE = "events_raw";

export const EVENTS_CATALOG_TOKEN_VARIABLE = "EVENTS_CATALOG_TOKEN";

export const EVENTS_CATALOG_MAINTENANCE: CatalogMaintenance = {
  snapshotExpiration: {
    maxSnapshotAge: "7d",
    minSnapshotsToKeep: 1,
    state: "enabled",
  },
};

const encodeRawEvent = Schema.encodeEffect(RawEventSchema);

export const unstructuredRow = (event: typeof RawEventSchema.Type) =>
  encodeRawEvent(event).pipe(Effect.map((value) => ({ value })));

const retainInProd =
  globalThis.__ALCHEMY_RUNTIME__ === true
    ? identity
    : retain(Stage.pipe(Effect.map((stage) => stage === "prod")));

export const basinFoundation = Effect.fn("basinFoundation")(
  function* basinFoundation({ id }: BasinOptions) {
    const { bucket, stream } = yield* basinStream(`${id}Events`);
    const salt = yield* Random(`${id}VisitorSalt`).pipe(retainInProd);

    return { bucket, salt, stream } as const;
  }
);

export const Basin = ({ id }: BasinOptions) =>
  Layer.unwrap(
    Effect.gen(function* buildBasinEvents() {
      const { bucket, salt, stream } = yield* basinFoundation({ id });

      if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
        yield* icebergSink({
          bucketName: bucket.bucketName,
          catalogTokenVariable: EVENTS_CATALOG_TOKEN_VARIABLE,
          maintenance: EVENTS_CATALOG_MAINTENANCE,
          name: `${id}Events`,
          streamName: stream.name,
          table: EVENTS_TABLE,
        });
      }

      const saltValue = yield* salt.text;
      const writer = yield* Cloudflare.Pipelines.WriteStream(stream);

      return Layer.mergeAll(
        Layer.succeed(EventSink, {
          send: Effect.fn("EventSink.send")((events: readonly RawEvent[]) =>
            Effect.forEach((event: RawEvent) => unstructuredRow(event))(
              events
            ).pipe(
              Effect.flatMap((records) => writer.send(records)),
              Effect.mapError((cause) => new EventSinkError({ cause })),
              Effect.provide(RuntimeContext.RuntimeContext.phantom)
            )
          ),
        }),
        Layer.succeed(VisitorSalt, {
          salt: saltValue.pipe(Effect.map((secret) => Redacted.value(secret))),
        })
      );
    })
  ).pipe(Layer.provide(Cloudflare.Pipelines.WriteStreamBinding));
