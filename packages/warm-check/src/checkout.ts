import { Effect, FileSystem, Option, Path } from "effect";
import { Digest } from "effect/crypto";

import { CheckerUnavailable } from "./errors/checker-unavailable.js";
import { runCommand } from "./run-command.js";

export const sourcePattern = /\.(?:[cm]?ts|tsx)$/u;

const configPattern =
  /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|tsconfig[^/]*\.json)$/u;

const skippedDirectories = new Set([
  ".agent-sources",
  ".agent_sources",
  ".alchemy",
  ".git",
  ".lake",
  ".pnpm-store",
  ".turbo",
  "node_modules",
]);

export interface CheckoutScan {
  readonly configs: readonly string[];
  readonly sources: ReadonlyMap<string, string>;
}

const signatureOf = (info: FileSystem.File.Info) =>
  [
    Option.match(info.mtime, {
      onNone: () => 0,
      onSome: (time) => time.getTime(),
    }),
    String(info.size),
    Option.getOrElse(info.ino, () => 0),
  ].join(":");

export const fileSignature = Effect.fnUntraced(function* fileSignature(
  file: string
) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.stat(file).pipe(Effect.map(signatureOf), Effect.option);
});

const listFiles = Effect.fnUntraced(function* listFiles(root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: string[] = [];
  let pending = [root];

  while (pending.length > 0) {
    const listings = yield* Effect.forEach(
      pending,
      (directory) =>
        fs.readDirectoryEntries(directory).pipe(
          Effect.orElseSucceed((): readonly FileSystem.DirectoryEntry[] => []),
          Effect.map((entries) => ({ directory, entries }))
        ),
      { concurrency: 32 }
    );

    pending = [];

    for (const { directory, entries } of listings) {
      const nestedCheckout =
        directory !== root && entries.some(({ name }) => name === ".git");

      for (const { name, type } of nestedCheckout ? [] : entries) {
        const file = path.join(directory, name);

        if (type === "Directory" && !skippedDirectories.has(name)) {
          pending.push(file);
        } else if (
          type === "File" &&
          (sourcePattern.test(name) || configPattern.test(name))
        ) {
          files.push(file);
        }
      }
    }
  }

  return files;
});

export const scanCheckout = Effect.fn("WarmCheck.scanCheckout")(
  function* scanCheckout(root: string) {
    const files = yield* listFiles(root);

    const signed = yield* Effect.forEach(
      files.filter((file) => sourcePattern.test(file)),
      (file) =>
        fileSignature(file).pipe(
          Effect.map((signature) => ({ file, signature }))
        ),
      { concurrency: 64 }
    );

    return {
      configs: files.filter((file) => configPattern.test(file)).toSorted(),
      sources: new Map(
        signed.flatMap(({ file, signature }) =>
          Option.match(signature, {
            onNone: () => [],
            onSome: (value) => [[file, value] as const],
          })
        )
      ),
    } satisfies CheckoutScan;
  }
);

export const findCheckout = Effect.fnUntraced(function* findCheckout(
  start: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const origin = yield* fs.realPath(start).pipe(
    Effect.mapError(
      (cause) =>
        new CheckerUnavailable({
          cause,
          detail: "the working folder is gone",
        })
    )
  );

  for (const marker of ["pnpm-workspace.yaml", ".git"]) {
    let directory = origin;

    while (true) {
      const found = yield* fs
        .exists(path.join(directory, marker))
        .pipe(Effect.orElseSucceed(() => false));

      if (found) {
        return directory;
      }

      const parent = path.dirname(directory);

      if (parent === directory) {
        break;
      }

      directory = parent;
    }
  }

  return origin;
});

export const resolveCompiler = Effect.fnUntraced(function* resolveCompiler(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const typescript = yield* fs
    .realPath(path.join(root, "node_modules/typescript"))
    .pipe(
      Effect.mapError(
        (cause) =>
          new CheckerUnavailable({
            cause,
            detail: "TypeScript is not installed at the checkout root",
          })
      )
    );

  const native = path.join(
    path.dirname(typescript),
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib",
    "tsc"
  );

  const hasNative = yield* fs
    .exists(native)
    .pipe(Effect.orElseSucceed(() => false));

  return hasNative ? native : path.join(root, "node_modules/.bin/tsc");
});

export const effectPatchMarker = "+effect-tsgo";

export const compilerVersion = Effect.fnUntraced(function* compilerVersion(
  root: string,
  compiler: string
) {
  const { exit, stdout } = yield* runCommand(root, compiler, [
    "--version",
  ]).pipe(
    Effect.mapError(
      (cause) =>
        new CheckerUnavailable({
          cause,
          detail: "the compiler did not start",
        })
    )
  );

  const version = /^Version (?<version>\S+)/u.exec(stdout)?.groups?.version;

  if (exit !== 0 || version === undefined) {
    return yield* new CheckerUnavailable({
      detail: "the compiler did not report a version",
    });
  }

  return version;
});

export const fingerprintCheckout = Effect.fn("WarmCheck.fingerprint")(
  function* fingerprintCheckout(
    root: string,
    compiler: string,
    configs: readonly string[]
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;

    const parts = yield* Effect.forEach(
      [path.join(root, "node_modules/.pnpm/lock.yaml"), ...configs],
      (file) =>
        fs.readFileString(file).pipe(
          Effect.orElseSucceed(() => "missing"),
          Effect.map((content) => [path.relative(root, file), content])
        ),
      { concurrency: 32 }
    );

    const compilerSignature = Option.getOrElse(
      yield* fileSignature(compiler),
      () => "missing"
    );

    return yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(
        JSON.stringify([compiler, compilerSignature, parts])
      )
    );
  }
);
