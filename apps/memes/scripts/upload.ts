import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { catalogId, MemesOperatorApi } from "@rat-stack/memes/memes.model";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as Digest from "effect/crypto/Digest";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { prepareImages, prepareLore } from "./manifest.ts";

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

const uploadCommand = Command.make(
  "upload",
  {
    manifest: Argument.String("manifest"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    loreOnly: Flag.Boolean("lore-only").pipe(Flag.withDefault(false)),
    url: Flag.String("url").pipe(Flag.optional),
  },
  Effect.fnUntraced(function* uploadManifest({
    manifest,
    dryRun,
    loreOnly,
    url,
  }) {
    const prepared = loreOnly
      ? (yield* prepareLore(manifest)).map((template) => ({
          template,
          upload: null,
        }))
      : (yield* prepareImages(manifest)).map(({ template, asset, bytes }) => ({
          template,
          upload: { template, asset, bytes },
        }));

    if (dryRun) {
      return yield* Effect.forEach(
        prepared,
        ({ template, upload }) =>
          Effect.log(
            upload === null
              ? `${template.id} (lore only)`
              : `${template.id} ${upload.asset.width}x${upload.asset.height} ${upload.asset.mediaType} ${upload.asset.sha256}`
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
      Effect.fnUntraced(function* uploadTemplate({ template, upload }) {
        if (upload === null) {
          yield* api.SaveTemplateLore(
            catalogId,
            { lore: template },
            { headers: { authorization } }
          );
        } else {
          const { key, mediaType } = upload.asset;

          const request = HttpClientRequest.put(
            `${origin}/operator/images/${key}`
          ).pipe(
            HttpClientRequest.setHeader("authorization", authorization),
            HttpClientRequest.bodyUint8Array(upload.bytes, mediaType)
          );

          yield* http.execute(request);
          yield* api.SaveTemplate(
            catalogId,
            { template: upload.template },
            { headers: { authorization } }
          );
        }

        yield* Effect.log(
          `Saved ${template.id} (${upload?.asset.key ?? "lore only"}).`
        );
      }),
      { discard: true }
    );
  }, Effect.scoped)
);

NodeRuntime.runMain(
  Command.run(uploadCommand, { version: "0.1.0" }).pipe(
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
