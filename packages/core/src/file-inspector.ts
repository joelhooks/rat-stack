import { Context, Effect, FileSystem, Layer } from "effect";

import { FileStatsError, summarizeBytes } from "./stats.js";
import type { FileStats, FileStatsFailure } from "./stats.js";

type ReadFailureTag = Effect.Error<
  ReturnType<FileSystem.FileSystem["readFile"]>
>["reason"]["_tag"];

const failureOf: Readonly<
  Record<ReadFailureTag, typeof FileStatsFailure.Type>
> = {
  AlreadyExists: "unreadable",
  BadArgument: "unreadable",
  BadResource: "unreadable",
  Busy: "unreadable",
  DirectoryNotEmpty: "unreadable",
  InvalidData: "unreadable",
  NotFound: "missing",
  PermissionDenied: "denied",
  TimedOut: "unreadable",
  UnexpectedEof: "unreadable",
  Unknown: "unreadable",
  WouldBlock: "unreadable",
  WriteZero: "unreadable",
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
              reason: failureOf[error.reason._tag],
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
