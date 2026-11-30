import { Template, maxImageBytes } from "@rat-stack/memes/template";
import { Effect, FileSystem, Path, Schema, Struct } from "effect";
import * as Digest from "effect/crypto/Digest";
import sharp from "sharp";

const ManifestEntry = Schema.Struct({
  ...Struct.omit(Template.fields, ["image"]),
  file: Schema.String.check(Schema.isTrimmed(), Schema.isBetweenLength(1, 512)),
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

export const prepareManifest = Effect.fnUntraced(function* prepareManifest(
  manifest: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const entries = yield* fs
    .readFileString(manifest)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Manifest)));

  const dir = path.dirname(path.resolve(manifest));

  const prepareImage = Effect.fnUntraced(function* prepareImage({
    file,
    ...lore
  }: typeof ManifestEntry.Type) {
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

    const template = yield* Schema.decodeUnknownEffect(Template)({
      ...lore,
      image: {
        key: sha256,
        byteLength: bytes.byteLength,
        width,
        height,
        sha256,
        mediaType,
      },
    });

    return { template, bytes };
  });

  return yield* Effect.forEach(prepareImage)(entries);
});
