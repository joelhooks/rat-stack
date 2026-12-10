import { Effect, FileSystem, Path } from "effect";

import { ReaderInputError } from "../../site/scripts/reader-input-error.ts";
import { readerAssetInputs } from "../../site/scripts/reader-site-inputs.ts";
import type { ReaderPageSummary } from "./reader-cache.ts";

export const copyReaderAssets = Effect.fn("reader.copyAssets")(
  function* copyReaderAssets(
    pages: readonly ReaderPageSummary[],
    clientDirectory: string,
    sourcePath: string,
    ogImages?: readonly string[],
    serializedPages?: string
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

    const haystack = serializedPages ?? JSON.stringify(pages);
    const referencedTokens = new Set<string>();

    for (const match of haystack.matchAll(/\/[^\s"'<>\\?#,)]+/gu)) {
      referencedTokens.add(match[0]);
    }

    const pagePrefixes = pages.flatMap((page) =>
      page.page.path === "/" ? [] : [`${page.page.path}/`]
    );

    const images = [
      ...new Set([
        ...(ogImages ??
          pages.map(
            (page) =>
              new URL(page.page.metadata.ogImagePath, page.origin).pathname
          )),
        ...manifest.images.filter(
          (image) =>
            referencedTokens.has(image) ||
            pagePrefixes.some((prefix) => image.startsWith(prefix))
        ),
      ]),
    ];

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
