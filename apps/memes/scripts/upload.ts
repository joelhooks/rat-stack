import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { catalogId, MemesOperatorApi } from "@rat-stack/memes/memes.model";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as Digest from "effect/crypto/Digest";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { prepareManifest } from "./manifest.ts";

class UploadInputError extends Schema.TaggedError<
  UploadInputError,
  { readonly brand: unique symbol }
>()("UploadInputError", {
  message: Schema.String,
}) {}

const originOf = (target: string | undefined) => {
  const url = target === undefined ? null : URL.parse(target);

  if (
    url === null ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }

  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  return url.protocol === "https:" || (loopback && url.protocol === "http:")
    ? url.origin
    : null;
};

const upload = Command.make(
  "upload",
  {
    manifest: Argument.String("manifest"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    url: Flag.String("url").pipe(Flag.optional),
  },
  Effect.fnUntraced(function* uploadManifest({ manifest, dryRun, url }) {
    const prepared = yield* prepareManifest(manifest);

    if (dryRun) {
      return yield* Effect.forEach(
        prepared,
        ({ template }) =>
          Effect.log(
            `${template.id} ${template.image.width}x${template.image.height} ${template.image.mediaType} ${template.image.sha256}`
          ),
        { discard: true }
      );
    }

    const origin = originOf(Option.getOrUndefined(url));

    if (origin === null) {
      return yield* new UploadInputError({
        message:
          "Upload target is invalid. Sending a bearer token requires HTTPS or local workerd. Fix: pass `--url <worker-origin>` or use `--dry-run`.",
      });
    }

    const token = yield* Config.option(Config.Redacted("MEMES_OPERATOR_TOKEN"));

    if (Option.isNone(token) || Redacted.value(token.value).length === 0) {
      return yield* new UploadInputError({
        message:
          "Upload token is missing. Uploads require operator authorization. Fix: supply `MEMES_OPERATOR_TOKEN` securely.",
      });
    }

    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const api = yield* MemesOperatorApi.clientHttp(`${origin}/operator/rpc`);
    const authorization = `Bearer ${Redacted.value(token.value)}`;

    return yield* Effect.forEach(
      prepared,
      Effect.fnUntraced(function* uploadTemplate({ template, bytes }) {
        const { key, mediaType } = template.image;

        const request = HttpClientRequest.put(
          `${origin}/operator/images/${key}`
        ).pipe(
          HttpClientRequest.setHeader("authorization", authorization),
          HttpClientRequest.bodyUint8Array(bytes, mediaType)
        );

        yield* http.execute(request);
        yield* api.SaveTemplate(
          catalogId,
          { template },
          { headers: { authorization } }
        );
        yield* Effect.log(`Saved ${template.id} (${key}).`);
      }),
      { discard: true }
    );
  }, Effect.scoped)
);

NodeRuntime.runMain(
  Command.run(upload, { version: "0.1.0" }).pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "error",
      cache: "no-store",
    }),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        Digest.layerWebCrypto
      )
    )
  )
);
