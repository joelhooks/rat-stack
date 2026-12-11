import { Effect, FileSystem, Path } from "effect";

import { ReaderInputError } from "../../site/scripts/reader-input-error.ts";
import { readerAssetInputs } from "../../site/scripts/reader-site-inputs.ts";
import type { ReaderPageFlags } from "../src/client/reader/model.ts";

export const distinctReaderAssetTargets = Effect.fnUntraced(
  function* distinctReaderAssetTargets(
    images: Iterable<string>,
    sourcePath: string
  ) {
    const path = yield* Path.Path;
    const listed = [...images];
    const owners = new Map<string, string>();

    for (const image of listed) {
      const key = path.normalize(image).normalize("NFC").toLowerCase();
      const owner = owners.get(key);

      if (owner !== undefined && owner !== image) {
        return yield* new ReaderInputError({
          message: `Reader assets ${owner} and ${image} name the same file once case, Unicode form and path spelling are folded. Assets are copied in parallel, so a case-insensitive disk or an equivalent path would keep whichever copy lands last. Fix: rename one image in \`apps/site/scripts/generate-content.ts\` so each asset has its own path.`,
          sourcePath,
        });
      }

      owners.set(key, image);
    }

    return [...new Set(listed)];
  }
);

export const copyReaderAssets = Effect.fn("reader.copyAssets")(
  function* copyReaderAssets(
    pages: readonly ReaderPageFlags[],
    clientDirectory: string,
    sourcePath: string,
    ogImages?: readonly string[]
  ) {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const { directory, manifest } = yield* readerAssetInputs;

    if (!pages.every((page) => page.page.generation === manifest.generation)) {
      return yield* new ReaderInputError({
        message:
          "Reader assets and pages have different generations; regenerate all reader inputs before building",
        sourcePath,
      });
    }

    const serialized = pages.map((page) => JSON.stringify(page));

    const pagePrefixes = pages.flatMap((page) =>
      page.page.path === "/" ? [] : [`${page.page.path}/`]
    );

    const selected = new Set<string>(
      ogImages ??
        pages.map(
          (page) =>
            new URL(page.page.metadata.ogImagePath, page.origin).pathname
        )
    );

    for (const image of manifest.images) {
      if (selected.has(image)) {
        continue;
      }

      if (
        pagePrefixes.some((prefix) => image.startsWith(prefix)) ||
        serialized.some((page) => page.includes(image))
      ) {
        selected.add(image);
      }
    }

    const images = yield* distinctReaderAssetTargets(selected, sourcePath);

    const directories = [
      ...new Set(
        images.map((image) => paths.dirname(`${clientDirectory}${image}`))
      ),
    ];

    yield* Effect.forEach(
      directories,
      (targetDir) => fs.makeDirectory(targetDir, { recursive: true }),
      { concurrency: 32, discard: true }
    );

    return yield* Effect.forEach(
      images,
      (image) =>
        fs.copyFile(`${directory}${image}`, `${clientDirectory}${image}`),
      { concurrency: 32 }
    );
  }
);
