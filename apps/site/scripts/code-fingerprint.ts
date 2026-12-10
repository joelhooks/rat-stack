import { Array as Arr, Effect, FileSystem, Order, Path } from "effect";
import * as Digest from "effect/crypto/Digest";

const sourceRoots = [
  "apps/site/scripts",
  "apps/site/src",
  "apps/web/scripts",
  "apps/web/src",
];

const sharedFiles = [
  "apps/site/package.json",
  "apps/web/package.json",
  "apps/web/effect-ui.ts",
  "apps/web/reader-pages.ts",
  "apps/web/vite.config.ts",
  "apps/web/website-build.ts",
  "apps/web/website-page-path.ts",
  "package.json",
  "pnpm-lock.yaml",
];

const skippedDirectories = new Set(["dist", "node_modules", "test"]);

const noEntries: readonly string[] = [];

const listSourceFiles = Effect.fnUntraced(function* listSourceFiles(
  root: string,
  directory: string
): Effect.fn.Return<
  readonly string[],
  never,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entries = yield* fs
    .readDirectory(path.join(root, directory))
    .pipe(Effect.orElseSucceed(() => noEntries));

  const nested = yield* Effect.forEach(
    entries.filter(
      (entry) => !entry.startsWith(".") && !skippedDirectories.has(entry)
    ),
    (entry) =>
      Effect.gen(function* classifyEntry() {
        const relative = `${directory}/${entry}`;

        const info = yield* fs
          .stat(path.join(root, relative))
          .pipe(Effect.orElseSucceed(() => null));

        if (info?.type === "Directory") {
          return yield* listSourceFiles(root, relative);
        }

        return info?.type === "File" && !entry.endsWith(".generated.ts")
          ? [relative]
          : [];
      }),
    { concurrency: 16 }
  );

  return nested.flat();
});

export const codeFingerprint = Effect.fn("codeFingerprint")(
  function* codeFingerprint(
    root: string,
    version: string,
    extraFiles: readonly string[] = []
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;
    const encoder = new TextEncoder();

    const packages = yield* fs
      .readDirectory(path.join(root, "packages"))
      .pipe(Effect.orElseSucceed(() => noEntries));

    const discovered = yield* Effect.forEach(
      [...sourceRoots, ...packages.map((name) => `packages/${name}/src`)],
      (directory) => listSourceFiles(root, directory),
      { concurrency: "unbounded" }
    );

    const files = Arr.sort(
      Arr.dedupe([
        ...sharedFiles,
        ...packages.map((name) => `packages/${name}/package.json`),
        ...extraFiles,
        ...discovered.flat(),
      ]),
      Order.String
    );

    const hashes = yield* Effect.forEach(
      files,
      (file) =>
        fs.readFile(path.join(root, file)).pipe(
          Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
          Effect.map((hash) => `${file}\0${hash}`),
          Effect.orElseSucceed(() => `${file}\0missing`)
        ),
      { concurrency: 64 }
    );

    return yield* digest.digestHex(
      Digest.sha256,
      encoder.encode(
        [version, process.version, process.arch, ...hashes].join("\n")
      )
    );
  }
);
