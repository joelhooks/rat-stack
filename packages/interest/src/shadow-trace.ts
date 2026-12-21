import type { DurableObjectState } from "@alchemy.run/cloudflare";
import { Effect, Schema } from "effect";

const capacity = 64;

export const ShadowTraceConfig = Schema.Struct({
  enabled: Schema.Boolean,
  maxEvents: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: capacity })
  ),
  storagePrefix: Schema.optionalKey(Schema.NonEmptyString),
});

export const ShadowTraceEvent = Schema.Struct({
  seq: Schema.Natural,
  action: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  state: Schema.Record(Schema.String, Schema.Unknown),
  recordedAt: Schema.Finite,
});

const StoredEvent = Schema.fromJsonString(
  Schema.Struct({
    ...ShadowTraceEvent.fields,
    args: Schema.optionalKey(Schema.Array(Schema.Json)),
    state: Schema.JsonObject,
  })
);

const decodeEvent = Schema.decodeUnknownEffect(StoredEvent);

const encodeEvent = Schema.encodeUnknownEffect(StoredEvent);

const validConfig = Schema.is(ShadowTraceConfig);

const defaults: typeof ShadowTraceConfig.Type = {
  enabled: false,
  maxEvents: capacity,
};

export const makeShadowTraceRecorder = (
  storage: DurableObjectState["Service"]["storage"],
  config: typeof ShadowTraceConfig.Type = defaults
) => {
  const { enabled, maxEvents, storagePrefix } = validConfig(config)
    ? config
    : defaults;

  const prefix =
    storagePrefix === undefined
      ? "shadow-trace"
      : `shadow-trace:${storagePrefix}`;

  const slot = (index: number) => `${prefix}:${index}`;
  const keys = Array.from({ length: capacity }, (_, index) => slot(index));
  let dropped = 0;

  const append = Effect.fnUntraced(
    function* append(event: typeof ShadowTraceEvent.Type) {
      const value = yield* encodeEvent(event);
      yield* storage.put(slot(event.seq % maxEvents), value, {
        allowUnconfirmed: true,
      });
    },
    Effect.catchCause(() =>
      Effect.sync(() => {
        dropped += 1;
      })
    )
  );

  const exportNdjson = Effect.fnUntraced(function* exportNdjson() {
    const rows = yield* storage.get(keys);

    const events = yield* Effect.forEach(rows.values(), (row) =>
      decodeEvent(row)
    );

    return events
      .toSorted((left, right) => left.seq - right.seq)
      .slice(-maxEvents)
      .map(({ action, args, state }) => JSON.stringify({ action, args, state }))
      .join("\n");
  });

  return {
    record: (event: typeof ShadowTraceEvent.Type) =>
      enabled ? append(event) : Effect.void,
    dropped: Effect.sync(() => dropped),
    exportNdjson,
    clear: () => storage.delete(keys).pipe(Effect.asVoid),
  };
};
