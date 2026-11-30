import {
  captionZoneOutsidePixels,
  imageSaveRefusal,
  ImageState,
  Template,
  TemplateImage,
  TemplateLore,
  maxImageBytes,
} from "@rat-stack/memes/template";
import { Effect, FileSystem, Path, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import sharp from "sharp";

const ManifestEntry = Schema.Struct({
  ...TemplateLore.fields,
  file: Schema.optionalKey(
    Schema.String.check(Schema.isTrimmed(), Schema.isBetweenLength(1, 512))
  ),
});

const Manifest = Schema.fromJsonString(
  Schema.Array(ManifestEntry).check(
    Schema.isBetweenLength(1, 32),
    Schema.makeFilter(
      (entries) => new Set(entries.map(({ id }) => id)).size === entries.length
    )
  )
);

export class ManifestImageError extends Schema.TaggedError<
  ManifestImageError,
  { readonly brand: unique symbol }
>()("ManifestImageError", {
  file: Schema.String,
  cause: Schema.Defect(),
}) {}

const mediaTypes = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
} as const;

const readManifest = Effect.fnUntraced(function* readManifest(
  manifest: string
) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs
    .readFileString(manifest)
    .pipe(Effect.flatMap(Schema.decodeEffect(Manifest)));
});

export const prepareLore = Effect.fnUntraced(function* prepareLore(
  manifest: string
) {
  const entries = yield* readManifest(manifest);

  return yield* Effect.forEach(
    ({ file: _, ...lore }: typeof ManifestEntry.Type) =>
      Schema.decodeEffect(TemplateLore)(lore)
  )(entries);
});

export const prepareImages = Effect.fnUntraced(function* prepareImages(
  manifest: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const entries = yield* readManifest(manifest);

  const dir = path.dirname(path.resolve(manifest));

  const prepareImage = Effect.fnUntraced(function* prepareImage({
    file,
    ...lore
  }: typeof ManifestEntry.Type) {
    if (file === undefined) {
      return yield* new ManifestImageError({
        file: lore.id,
        cause:
          "No file is declared. Image mode needs local bytes. Fix: set `file` or use `--lore-only`.",
      });
    }

    const local = path.resolve(dir, file);
    const stat = yield* fs.stat(local);

    if (stat.type !== "File" || stat.size > BigInt(maxImageBytes)) {
      return yield* new ManifestImageError({
        file,
        cause: "Provide a regular image file of at most 8 MiB.",
      });
    }

    const bytes = yield* fs.readFile(local);

    const { format, width, height } = yield* Effect.tryPromise({
      try: () => sharp(bytes).metadata(),
      catch: (cause) => new ManifestImageError({ file, cause }),
    });

    const mediaType =
      format === "png" || format === "jpeg" || format === "webp"
        ? mediaTypes[format]
        : undefined;

    const sha256 = yield* digest.digestHex(Digest.sha256, bytes);

    const asset = yield* Schema.decodeUnknownEffect(TemplateImage)({
      key: sha256,
      byteLength: bytes.byteLength,
      width,
      height,
      sha256,
      mediaType,
    });

    const zone = captionZoneOutsidePixels(lore, asset);

    if (zone !== undefined) {
      return yield* new ManifestImageError({
        file,
        cause: `Caption zone ${zone.id} is too small at ${asset.width}×${asset.height}. The zone must have at least one pixel of width and one pixel row per declared line. Fix: enlarge the zone in the manifest.`,
      });
    }

    const template = yield* Schema.decodeEffect(Template)({
      ...lore,
      image: ImageState.cases.Available.make({ asset }),
    });

    const refusal = imageSaveRefusal(template);

    if (refusal !== null) {
      return yield* new ManifestImageError({ file, cause: refusal });
    }

    return { template, asset, bytes };
  });

  return yield* Effect.forEach(prepareImage)(entries);
});
