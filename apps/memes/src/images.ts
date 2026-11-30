import type * as Cloudflare from "@alchemy.run/cloudflare";
import { ImageUnavailable } from "@rat-stack/memes/memes.model";
import {
  ImageMediaType,
  ImageSha,
  maxImageBytes,
} from "@rat-stack/memes/template";
import type { TemplateImage } from "@rat-stack/memes/template";
import { ByteSize, Effect, Option, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const ascii = (bytes: Uint8Array, offset: number, value: string) =>
  new TextDecoder().decode(bytes.subarray(offset, offset + value.length)) ===
  value;

const identifiesAs = (
  bytes: Uint8Array,
  mediaType: typeof ImageMediaType.Type
) => {
  switch (mediaType) {
    case "image/png": {
      return [137, 80, 78, 71, 13, 10, 26, 10].every(
        (byte, index) => bytes.at(index) === byte
      );
    }

    case "image/jpeg": {
      return bytes.at(0) === 255 && bytes.at(1) === 216 && bytes.at(2) === 255;
    }

    case "image/webp": {
      return ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP");
    }

    default: {
      return false;
    }
  }
};

const isImageSha = Schema.is(ImageSha);

const isImageMediaType = Schema.is(ImageMediaType);

export const putImage = Effect.fnUntraced(function* putImage(
  bucket: Cloudflare.R2.ReadWriteBucketClient,
  request: HttpServerRequest.HttpServerRequest,
  key: string
) {
  const mediaType = request.headers["content-type"];

  if (!isImageSha(key) || !isImageMediaType(mediaType)) {
    return HttpServerResponse.text(
      "Invalid image key or media type. Upload with the catalog script.",
      { status: 400 }
    );
  }

  const body = yield* request.arrayBuffer.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(maxImageBytes)
    ),
    Effect.option
  );

  if (Option.isNone(body)) {
    return HttpServerResponse.text(
      "Image body unreadable or over 8 MiB. Check the local file.",
      { status: 400 }
    );
  }

  const bytes = new Uint8Array(body.value);
  const digest = yield* Digest.Digest;
  const sha256 = yield* digest.digestHex(Digest.sha256, bytes);

  if (sha256 !== key || !identifiesAs(bytes, mediaType)) {
    return HttpServerResponse.text(
      "Image bytes do not match the digest or media type. Check the local file.",
      { status: 422 }
    );
  }

  yield* bucket.put(key, bytes, { httpMetadata: { contentType: mediaType } });

  return HttpServerResponse.empty({ status: 204 });
});

const unavailableImage = (image: typeof TemplateImage.Type) =>
  new ImageUnavailable({
    message: `Base image ${image.key} is missing or does not match its declared size, media type, or SHA-256. A template must reference verified bytes. Fix: run \`pnpm --filter @rat-stack/memes-server upload <manifest> --url <worker-origin>\`.`,
  });

export const verifyImage = Effect.fnUntraced(function* verifyImage(
  bucket: Cloudflare.R2.ReadWriteBucketClient,
  image: typeof TemplateImage.Type
) {
  const unavailable = unavailableImage(image);

  const object = yield* bucket
    .get(image.key)
    .pipe(Effect.mapError(() => unavailable));

  if (
    object === null ||
    object.size !== image.byteLength ||
    object.httpMetadata?.contentType !== image.mediaType
  ) {
    return yield* unavailable;
  }

  const bytes = new Uint8Array(
    yield* object.arrayBuffer().pipe(Effect.mapError(() => unavailable))
  );

  const digest = yield* Digest.Digest;
  const sha256 = yield* digest.digestHex(Digest.sha256, bytes);

  return yield* bytes.byteLength === image.byteLength &&
  sha256 === image.sha256 &&
  identifiesAs(bytes, image.mediaType)
    ? Effect.void
    : unavailable;
});

export const getImage = Effect.fnUntraced(function* getImage(
  bucket: Cloudflare.R2.ReadWriteBucketClient,
  image: typeof TemplateImage.Type
) {
  const object = yield* bucket.get(image.key);

  if (object === null) {
    return HttpServerResponse.text("Base image not found.", { status: 404 });
  }

  return HttpServerResponse.stream(object.body, {
    contentLength: object.size,
    contentType: image.mediaType,
    headers: { etag: object.httpEtag },
  });
});
