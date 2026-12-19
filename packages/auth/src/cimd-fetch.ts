import { Context, Duration, Effect, Layer, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { CimdFetchUnavailable } from "./cimd-fetch-unavailable.js";
import { CimdMetadataInvalid } from "./cimd-metadata-invalid.js";
import { parseMetadata } from "./cimd-metadata.js";
import { CimdUrlRefused } from "./cimd-url-refused.js";

export class CimdFetcher extends Context.Service<
  CimdFetcher,
  {
    readonly fetch: (
      request: Request
    ) => Effect.Effect<Response, CimdFetchUnavailable | CimdUrlRefused>;
  }
>()("@rat-stack/auth/cimd-fetch/CimdFetcher") {}

const networkFailure = () => new CimdFetchUnavailable({ reason: "network" });

export const cimdFetcherLayer = Layer.effect(
  CimdFetcher,
  Effect.gen(function* makeCimdFetcher() {
    const send = yield* FetchHttpClient.Fetch;

    return CimdFetcher.of({
      fetch: Effect.fn("CimdFetcher.fetch")((request) =>
        Effect.tryPromise({
          try: () => send(request),
          catch: networkFailure,
        })
      ),
    });
  })
);

export const CimdTimeout = Context.Reference<Duration.Duration>(
  "@rat-stack/auth/cimd-fetch/CimdTimeout",
  { defaultValue: () => Duration.seconds(5) }
);

const maxBytes = 65_536;

const checkResponse = Effect.fn("Cimd.checkResponse")(function* checkResponse(
  response: Response
) {
  const { status } = response;

  if (
    response.redirected ||
    response.type === "opaqueredirect" ||
    (status >= 300 && status < 400)
  ) {
    return yield* new CimdUrlRefused({ reason: "redirect" });
  }

  if (status === 429 || (status >= 500 && status < 600)) {
    return yield* new CimdFetchUnavailable({ reason: "status", status });
  }

  if (!response.ok) {
    return yield* new CimdMetadataInvalid({ reason: "status", status });
  }

  if (Number(response.headers.get("content-length")) > maxBytes) {
    return yield* new CimdMetadataInvalid({ reason: "size" });
  }

  if (!response.body) {
    return yield* new CimdMetadataInvalid({ reason: "document" });
  }

  return response.body;
});

export const fetchMetadata = Effect.fn("Cimd.fetchMetadata")(
  function* fetchMetadata(fetcher: CimdFetcher["Service"], clientId: string) {
    const signal = yield* Effect.abortSignal;

    const response = yield* fetcher.fetch(
      new Request(clientId, {
        redirect: "manual",
        signal,
        credentials: "omit",
        cache: "no-store",
        headers: { accept: "application/json" },
      })
    );

    const body = yield* checkResponse(response);

    const buffer = new Uint8Array(maxBytes);

    const length = yield* Stream.fromReadableStream<
      Uint8Array,
      CimdFetchUnavailable
    >({
      evaluate: () => body,
      onError: networkFailure,
    }).pipe(
      Stream.runFoldEffect(
        () => 0,
        (offset, chunk) => {
          const end = offset + chunk.byteLength;

          if (end > maxBytes) {
            return Effect.fail(new CimdMetadataInvalid({ reason: "size" }));
          }

          buffer.set(chunk, offset);

          return Effect.succeed(end);
        }
      )
    );

    return yield* parseMetadata(clientId, buffer.subarray(0, length));
  },
  Effect.scoped
);
