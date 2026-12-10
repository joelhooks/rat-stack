import { Context, Effect, FileSystem, Layer } from "effect";

import { FileStatsError, summarizeBytes } from "./stats.js";
import type { FileStats, FileStatsFailure } from "./stats.js";

const failureOf = (tag: string): typeof FileStatsFailure.Type => {
  if (tag === "NotFound") {
    return "missing";
  }

  return tag === "PermissionDenied" ? "denied" : "unreadable";
};

export class FileInspector extends Context.Service<
  FileInspector,
  {
    readonly inspect: (
      path: string
    ) => Effect.Effect<FileStats, FileStatsError>;
  }
>()("@rat-stack/core/file-inspector/FileInspector", {
  make: Effect.gen(function* makeFileInspector() {
    const fileSystem = yield* FileSystem.FileSystem;

    const inspect = Effect.fn("FileInspector.inspect")(function* inspect(
      path: string
    ) {
      const content = yield* fileSystem.readFile(path).pipe(
        Effect.mapError(
          (error) =>
            new FileStatsError({
              cause: error,
              path,
              reason: failureOf(error.reason._tag),
            })
        )
      );

      return summarizeBytes(path, content);
    });

    return { inspect } as const;
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
