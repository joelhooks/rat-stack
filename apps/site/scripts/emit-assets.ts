// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build-only content addressing uses Node's SHA-256 implementation.
import { createHash } from "node:crypto";

import { Effect, FileSystem, Path, Schema } from "effect";

import { ContentAssetManifest } from "../src/asset-manifest.ts";
import { buildError, violation } from "./content-error.ts";

export { ContentAssetManifest } from "../src/asset-manifest.ts";

interface AssetPage {
  readonly routePath: string;
  readonly documentHtml: string;
  readonly text: string;
}

interface AssetImage {
  readonly path: string;
  readonly base64: string;
}

interface AssetContent {
  readonly pages: readonly AssetPage[];
  readonly images: readonly AssetImage[];
  readonly data?: readonly {
    readonly path: string;
    readonly value: Schema.Json;
  }[];
}

export const contentAssetGeneration = (input: AssetContent) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        data: input.data,
        images: input.images,
        pages: input.pages,
      })
    )
    .digest("hex");

export const emitAssets = Effect.fn("emitAssets")(
  function* writeContentAssets(
    input: AssetContent & { readonly directory: string }
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(input.directory), { recursive: true });

    const temporary = yield* fs.makeTempDirectoryScoped({
      directory: path.dirname(input.directory),
      prefix: ".content-assets.",
    });

    const generation = contentAssetGeneration(input);

    const assets = path.join(input.directory, "assets", generation);
    const documents = path.join(input.directory, "documents", generation);
    yield* fs.makeDirectory(assets, { recursive: true });
    yield* fs.makeDirectory(documents, { recursive: true });

    const pages: (typeof ContentAssetManifest.Type.pages)[number][] =
      input.pages.map((page) => {
        const name = page.routePath === "/" ? "/index" : page.routePath;

        return {
          document: `${name}.html`,
          markdown: `${name}.md`,
          route: page.routePath,
        };
      });

    const targets = [
      ...pages.flatMap((entry) => [
        path.join(documents, entry.document.slice(1)),
        path.join(assets, entry.markdown.slice(1)),
      ]),
      ...input.images.map((image) => path.join(assets, image.path.slice(1))),
      ...(input.data ?? []).map((record) =>
        path.join(assets, record.path.slice(1))
      ),
    ];

    const seenTargets = new Map<string, string>();

    for (const target of targets) {
      const key = target.normalize("NFC").toLowerCase();
      const first = seenTargets.get(key);

      if (first !== undefined) {
        return yield* violation(
          first === target
            ? `Two content assets write ${target}.`
            : `Content assets ${first} and ${target} differ only in case or Unicode form.`,
          "Assets are written in parallel, so a shared target would keep whichever write lands last, and a case-insensitive disk merges paths that differ only in case.",
          "rename the page route, image path or data path in `apps/site/scripts/generate-content.ts` so each asset has its own file."
        );
      }

      seenTargets.set(key, target);
    }

    const directories = new Set<string>([assets, documents]);

    for (const entry of pages) {
      directories.add(
        path.dirname(path.join(documents, entry.document.slice(1)))
      );
      directories.add(path.dirname(path.join(assets, entry.markdown.slice(1))));
    }

    for (const image of input.images) {
      directories.add(path.dirname(path.join(assets, image.path.slice(1))));
    }

    for (const record of input.data ?? []) {
      directories.add(path.dirname(path.join(assets, record.path.slice(1))));
    }

    yield* Effect.forEach(
      [...directories],
      (directory) => fs.makeDirectory(directory, { recursive: true }),
      { concurrency: 32, discard: true }
    );

    const writeAtomicString = Effect.fnUntraced(function* writeString(
      temporaryName: string,
      target: string,
      content: string
    ) {
      const temporaryFile = path.join(temporary, temporaryName);
      yield* fs.writeFileString(temporaryFile, content);
      yield* fs.rename(temporaryFile, target);
    });

    const writeAtomicBytes = Effect.fnUntraced(function* writeBytes(
      temporaryName: string,
      target: string,
      content: Uint8Array
    ) {
      const temporaryFile = path.join(temporary, temporaryName);
      yield* fs.writeFile(temporaryFile, content);
      yield* fs.rename(temporaryFile, target);
    });

    yield* Effect.forEach(
      input.pages.map((page, index) => ({
        entry: pages[index],
        index,
        page,
      })),
      ({ entry, index, page }) =>
        entry === undefined
          ? Effect.void
          : Effect.all(
              [
                writeAtomicString(
                  `page-${index}.html`,
                  path.join(documents, entry.document.slice(1)),
                  page.documentHtml
                ),
                writeAtomicString(
                  `page-${index}.md`,
                  path.join(assets, entry.markdown.slice(1)),
                  page.text
                ),
              ],
              { concurrency: "unbounded", discard: true }
            ),
      { concurrency: 32, discard: true }
    );

    yield* Effect.forEach(
      input.images.map((image, index) => ({ image, index })),
      ({ image, index }) =>
        writeAtomicBytes(
          `image-${index}`,
          path.join(assets, image.path.slice(1)),
          Buffer.from(image.base64, "base64")
        ),
      { concurrency: 32, discard: true }
    );

    yield* Effect.forEach(
      (input.data ?? []).map((record, index) => ({ index, record })),
      ({ index, record }) =>
        writeAtomicString(
          `data-${index}.json`,
          path.join(assets, record.path.slice(1)),
          JSON.stringify({ data: record.value, generation })
        ),
      { concurrency: 32, discard: true }
    );

    const manifest = {
      data: input.data?.map((record) => record.path),
      generation,
      images: input.images.map((image) => image.path),
      pages,
    };

    const temporaryManifest = path.join(temporary, "manifest.json");
    yield* fs.writeFileString(temporaryManifest, JSON.stringify(manifest));
    const manifestPath = path.join(input.directory, "manifest.json");
    yield* fs.rename(temporaryManifest, manifestPath);

    for (const tree of ["assets", "documents"]) {
      for (const entry of yield* fs.readDirectory(
        path.join(input.directory, tree)
      )) {
        const current = yield* Schema.decodeEffect(
          Schema.fromJsonString(ContentAssetManifest)
        )(yield* fs.readFileString(manifestPath));

        if (entry !== generation && entry !== current.generation) {
          yield* fs.remove(path.join(input.directory, tree, entry), {
            force: true,
            recursive: true,
          });
        }
      }
    }

    return manifest;
  },
  Effect.scoped,
  Effect.mapError((cause) => buildError("emit assets", "content assets", cause))
);
