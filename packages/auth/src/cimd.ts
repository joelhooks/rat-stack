import { Clock, Context, Effect, Layer, Schema } from "effect";

import { CimdFetchUnavailable } from "./cimd-fetch-unavailable.js";
import { CimdFetcher, CimdTimeout, fetchMetadata } from "./cimd-fetch.js";
import type { CimdMetadataInvalid } from "./cimd-metadata-invalid.js";
import { canonicalClientId } from "./cimd-metadata.js";
import type { CimdMetadata } from "./cimd-metadata.js";
import type { CimdUrlRefused } from "./cimd-url-refused.js";

export { CimdFetcher, cimdFetcherLayer, CimdTimeout } from "./cimd-fetch.js";

export { canonicalClientId, CimdMetadata } from "./cimd-metadata.js";

export { CimdUrlRefused } from "./cimd-url-refused.js";

export { CimdMetadataInvalid } from "./cimd-metadata-invalid.js";

export { CimdFetchUnavailable } from "./cimd-fetch-unavailable.js";

interface Entry {
  readonly fetchedAtMs: number;
  readonly metadata: typeof CimdMetadata.Type;
}

export type CimdResolution = Entry &
  (
    | { readonly provenance: "fresh" }
    | { readonly provenance: "lastKnownGood"; readonly staleForMs: number }
  );

export class CimdCache extends Context.Service<
  CimdCache,
  {
    readonly resolve: (
      input: string
    ) => Effect.Effect<
      CimdResolution,
      CimdUrlRefused | CimdMetadataInvalid | CimdFetchUnavailable
    >;
    readonly size: Effect.Effect<number>;
  }
>()("@rat-stack/auth/cimd/CimdCache") {}

const CacheOptions = Schema.Struct({
  maxEntries: Schema.Int.check(Schema.isGreaterThan(0)),
  freshTtlMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  maxStaleMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const decodeOptions = Schema.decodeEffect(CacheOptions);

const fresh = (entry: Entry): CimdResolution => ({
  ...entry,
  provenance: "fresh",
});

export const cimdCacheLayer = (options: typeof CacheOptions.Type) =>
  Layer.effect(
    CimdCache,
    Effect.gen(function* makeCimdCache() {
      const { maxEntries, freshTtlMs, maxStaleMs } =
        yield* decodeOptions(options);

      const fetcher = yield* CimdFetcher;
      const duration = yield* CimdTimeout;
      const entries = new Map<string, Entry>();

      const store = (key: string, entry: Entry) => {
        entries.delete(key);

        if (entries.size >= maxEntries) {
          const oldest = entries.keys().next();

          if (oldest.done !== true) {
            entries.delete(oldest.value);
          }
        }

        entries.set(key, entry);

        return fresh(entry);
      };

      const fallback = Effect.fn("CimdCache.fallback")(function* fallback(
        key: string,
        error: CimdFetchUnavailable
      ): Effect.fn.Return<CimdResolution, CimdFetchUnavailable> {
        const now = yield* Clock.currentTimeMillis;
        const entry = entries.get(key);

        if (!entry || now < entry.fetchedAtMs) {
          return yield* error;
        }

        const staleForMs = now - entry.fetchedAtMs - freshTtlMs;

        if (staleForMs < 0) {
          return fresh(entry);
        }

        if (staleForMs >= maxStaleMs) {
          entries.delete(key);

          return yield* error;
        }

        return { ...entry, provenance: "lastKnownGood", staleForMs };
      });

      const refresh = Effect.fn("CimdCache.refresh")(function* refresh(
        key: string
      ) {
        const metadata = yield* fetchMetadata(fetcher, key).pipe(
          Effect.timeoutOrElse({
            duration,
            orElse: () =>
              Effect.fail(new CimdFetchUnavailable({ reason: "timeout" })),
          })
        );

        const fetchedAtMs = yield* Clock.currentTimeMillis;

        return store(key, { fetchedAtMs, metadata });
      });

      const resolve = Effect.fn("CimdCache.resolve")(function* resolve(
        input: string
      ) {
        const key = yield* canonicalClientId(input);
        const now = yield* Clock.currentTimeMillis;
        const entry = entries.get(key);

        if (
          entry &&
          now >= entry.fetchedAtMs &&
          now - entry.fetchedAtMs < freshTtlMs
        ) {
          return fresh(entry);
        }

        const invalidate = () => Effect.sync(() => entries.delete(key));

        return yield* refresh(key).pipe(
          Effect.tapErrorTag("CimdMetadataInvalid", invalidate),
          Effect.tapErrorTag("CimdUrlRefused", invalidate),
          Effect.catchTag("CimdFetchUnavailable", (error) =>
            fallback(key, error)
          )
        );
      });

      return CimdCache.of({ resolve, size: Effect.sync(() => entries.size) });
    })
  );

export const resolveCimd = Effect.fn("resolveCimd")(function* resolveCimd(
  input: string
) {
  const cache = yield* CimdCache;

  return yield* cache.resolve(input);
});
