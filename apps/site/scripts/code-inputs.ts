import type { CodeFence, FenceJob } from "@rat-stack/code-snippets";
import { isBrainSource, listBrainSources } from "@rat-stack/lore/wiki-compiler";
import { Effect, FileSystem, Path } from "effect";

import { collectCodeFences } from "./code-pipeline.ts";
import type { ContentBuildError } from "./content-error.ts";
import { buildError } from "./content-error.ts";
import { lawSpecs, resolveSourcePath } from "./content-specs.ts";

export interface CodeFencesCache {
  readonly get: (
    sourcePath: string,
    source: string
  ) => readonly CodeFence[] | undefined;
  readonly set: (
    sourcePath: string,
    source: string,
    fences: readonly CodeFence[]
  ) => void;
}

const fenceSourcesIn = Effect.fn("fenceSourcesIn")(function* fenceSourcesIn(
  root: string,
  directory: string
): Effect.fn.Return<
  readonly string[],
  ContentBuildError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entries = yield* fs
    .readDirectory(path.join(root, directory))
    .pipe(
      Effect.mapError((cause) =>
        buildError("code preflight directory", directory, cause)
      )
    );

  yield* listBrainSources(entries, directory);

  const paths: string[] = [];

  for (const entry of entries.toSorted()) {
    const sourcePath = `${directory}/${entry}`;

    const stat = yield* fs
      .stat(path.join(root, sourcePath))
      .pipe(
        Effect.mapError((cause) =>
          buildError("code preflight stat", sourcePath, cause)
        )
      );

    if (stat.type === "Directory") {
      paths.push(...(yield* fenceSourcesIn(root, sourcePath)));
    } else if (isBrainSource(sourcePath) || sourcePath.endsWith(".md")) {
      paths.push(sourcePath);
    }
  }

  return paths;
});

export const collectBuildFences = Effect.fn("collectBuildFences")(
  function* collectBuildFences(
    root: string,
    cache?: CodeFencesCache
  ): Effect.fn.Return<
    readonly FenceJob[],
    ContentBuildError,
    FileSystem.FileSystem | Path.Path
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const paths = [
      ...new Set([
        ...(yield* Effect.forEach(({ sourcePath }: (typeof lawSpecs)[number]) =>
          resolveSourcePath(root, sourcePath)
        )(lawSpecs)),
        ...(yield* Effect.forEach(
          [
            ".brain/resources/lore",
            ".brain/areas",
            "skills",
            "apps/site/content",
          ],
          (directory) => fenceSourcesIn(root, directory)
        )).flat(),
      ]),
    ];

    const sources = yield* Effect.forEach(
      paths,
      (sourcePath: string) =>
        fs.readFileString(path.join(root, sourcePath)).pipe(
          Effect.mapError((cause) =>
            buildError("code preflight read", sourcePath, cause)
          ),
          Effect.map((source) => ({ source, sourcePath }))
        ),
      { concurrency: 32 }
    );

    return sources.flatMap(({ source, sourcePath }) => {
      const cached = cache?.get(sourcePath, source);

      if (cached !== undefined) {
        return cached.map((node) => ({ node, sourcePath }));
      }

      const nodes = collectCodeFences(source, sourcePath);
      cache?.set(sourcePath, source, nodes);

      return nodes.map((node) => ({ node, sourcePath }));
    });
  }
);
