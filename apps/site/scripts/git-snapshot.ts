import {
  SourceFault,
  SourceRepository,
  decodeRepositories,
  parseCodeRequest,
} from "@rat-stack/code-snippets";
import type { FenceJob } from "@rat-stack/code-snippets";
import {
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  Stream,
} from "effect";
import * as Digest from "effect/crypto/Digest";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { codeRepositories } from "./code-config.ts";

const snapshotPath = ".brain/data/git-snapshot.json";

const Snapshot = Schema.Struct({
  files: Schema.Record(Schema.String, Schema.String),
  queries: Schema.Record(Schema.String, Schema.String),
  version: Schema.Literal(1),
});

export class GitSnapshotError extends Schema.TaggedError<
  GitSnapshotError,
  { readonly brand: unique symbol }
>()("GitSnapshotError", {
  cause: Schema.optionalKey(Schema.Defect()),
  entry: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.reason}: ${this.entry}. The content build reads Git history only through this snapshot, so every checkout renders the same pages. Fix: run \`pnpm git-snapshot\` in a full checkout after your last commit, then commit \`.brain/data/git-snapshot.json\` on its own.`;
  }
}

interface RevisionLogIndex {
  readonly firstFollow: ReadonlyMap<string, string>;
  readonly firstTouch: ReadonlyMap<string, string>;
}

const emptyRevisionLogIndex: RevisionLogIndex = {
  firstFollow: new Map(),
  firstTouch: new Map(),
};

const parseRevisionLog = (output: string): RevisionLogIndex => {
  const firstTouch = new Map<string, string>();
  const firstFollow = new Map<string, string>();

  for (const record of output.split("\u001E")) {
    const trimmed = record.trim();

    if (trimmed === "") {
      continue;
    }

    const lines = trimmed.split("\n");
    const [header = ""] = lines;
    const [date = "", hash = "", parents = ""] = header.split("\t");
    const isMerge = parents.trim().includes(" ");

    for (let index = 1; index < lines.length; index += 1) {
      const line = lines[index];

      if (line === undefined || line === "") {
        continue;
      }

      const [status = "", firstPath, secondPath] = line.split("\t");

      const target =
        status.startsWith("R") || status.startsWith("C")
          ? secondPath
          : firstPath;

      if (target === undefined || target === "") {
        continue;
      }

      if (!firstTouch.has(target)) {
        firstTouch.set(target, `${date}\t${hash}\n`);
      }

      if (!isMerge && !firstFollow.has(target)) {
        firstFollow.set(target, `\u001E${date}\t${hash}\n\n${line}\n`);
      }
    }
  }

  return { firstFollow, firstTouch };
};

const touchPrefix = [
  "log",
  "-n",
  "1",
  "--date=short",
  "--format=%ad%x09%H",
] as const;

const followPrefix = [
  "log",
  "--follow",
  "-n",
  "1",
  "--find-renames=100%",
  "--name-status",
  "--date=short",
  "--format=%x1e%ad%x09%H",
  "--",
] as const;

const hasPrefix = (args: readonly string[], prefix: readonly string[]) =>
  prefix.every((token, index) => args[index] === token);

const matchLastChangeQuery = (args: readonly string[]) => {
  if (
    args.length === 8 &&
    hasPrefix(args, touchPrefix) &&
    args.at(6) === "--"
  ) {
    const revision = args.at(5);
    const sourcePath = args.at(7);

    if (revision !== undefined && sourcePath !== undefined) {
      return { kind: "touch" as const, revision, sourcePath };
    }
  }

  if (args.length === 10 && hasPrefix(args, followPrefix)) {
    const sourcePath = args.at(9);

    if (sourcePath !== undefined) {
      return { kind: "follow" as const, revision: "HEAD", sourcePath };
    }
  }

  return null;
};

export const openGitSnapshot = Effect.fn("openGitSnapshot")(
  function* openSnapshot(root: string, regenerate: boolean) {
    const fs = yield* FileSystem.FileSystem;
    const digest = yield* Digest.Digest;
    const encoder = new TextEncoder();

    const hash = (algorithm: Digest.Algorithm, text: string) =>
      digest.digestHex(algorithm, encoder.encode(text));

    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const command = (
      args: readonly string[],
      stdin?: Uint8Array<ArrayBuffer>
    ) =>
      stdin === undefined
        ? ChildProcess.make("git", args, { cwd: root })
        : ChildProcess.make("git", args, {
            cwd: root,
            stdin: Stream.succeed(stdin),
          });

    const runGitBytes = (
      args: readonly string[],
      entry: string,
      stdin: Uint8Array<ArrayBuffer>
    ) =>
      Effect.scoped(
        Effect.gen(function* spawnGitBytes() {
          const handle = yield* spawner.spawn(command(args, stdin));

          const [chunks, exitCode] = yield* Effect.all(
            [Stream.runCollect(handle.stdout), handle.exitCode],
            { concurrency: "unbounded" }
          );

          return { buffer: Buffer.concat([...chunks]), exitCode };
        }).pipe(
          Effect.mapError(
            (cause) =>
              new GitSnapshotError({
                cause,
                entry,
                reason: "Git query failed",
              })
          )
        )
      );

    const inside = yield* spawner.exitCode(command(["rev-parse", "--git-dir"]));
    const checkout = inside === 0;

    if (regenerate && !checkout) {
      return yield* new GitSnapshotError({
        entry: snapshotPath,
        reason: "Snapshot generation requires Git",
      });
    }

    if (checkout) {
      const shallowFile = path.resolve(
        root,
        (yield* spawner.string(
          command(["rev-parse", "--git-path", "shallow"])
        )).trim()
      );

      const boundaries = (yield* fs.exists(shallowFile))
        ? (yield* fs.readFileString(shallowFile))
            .split("\n")
            .filter((line) => line.length > 0)
        : [];

      const ancestry = yield* Effect.forEach((boundary: string) =>
        spawner.exitCode(
          command(["merge-base", "--is-ancestor", boundary, "HEAD"])
        )
      )(boundaries);

      if (ancestry.some((code) => code === 0)) {
        return yield* new GitSnapshotError({
          entry: snapshotPath,
          reason: "Full Git history is required",
        });
      }
    }

    const loaded = regenerate
      ? ({ files: {}, queries: {}, version: 1 } satisfies typeof Snapshot.Type)
      : yield* fs.readFileString(path.join(root, snapshotPath)).pipe(
          Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Snapshot))),
          Effect.mapError(
            (cause) =>
              new GitSnapshotError({
                cause,
                entry: snapshotPath,
                reason: "Missing or invalid snapshot",
              })
          )
        );

    const queries = new Map(Object.entries(loaded.queries));
    const files = new Map(Object.entries(loaded.files));
    const verifiedQueries = new Map<string, string>();
    const verifiedFiles = new Map<string, string>();
    const logIndices = new Map<string, RevisionLogIndex>();

    const pendingLogIndices = new Map<
      string,
      Deferred.Deferred<RevisionLogIndex, GitSnapshotError>
    >();

    const catFileObjects = new Map<string, string>();
    const catFileHashes = new Map<string, string>();

    const revisionLogIndex = Effect.fnUntraced(function* revisionLogIndex(
      revision: string
    ) {
      const cached = logIndices.get(revision);

      if (cached !== undefined) {
        return cached;
      }

      const inflight = pendingLogIndices.get(revision);

      if (inflight !== undefined) {
        return yield* Deferred.await(inflight);
      }

      const deferred = yield* Deferred.make<
        RevisionLogIndex,
        GitSnapshotError
      >();

      pendingLogIndices.set(revision, deferred);

      const args = [
        "-c",
        "core.quotepath=false",
        "log",
        "-c",
        "--date=short",
        "--format=%x1e%ad%x09%H%x09%P",
        "--name-status",
        "--find-renames=100%",
        revision,
      ];

      const output = yield* spawner
        .string(command(args))
        .pipe(Effect.orElseSucceed(() => ""));

      const index = output.includes("\u001E")
        ? parseRevisionLog(output)
        : emptyRevisionLogIndex;

      logIndices.set(revision, index);
      pendingLogIndices.delete(revision);
      yield* Deferred.succeed(deferred, index);

      return index;
    });

    const prefetchObjects = Effect.fnUntraced(function* prefetchObjects(
      showObjects: readonly string[],
      revParseObjects: readonly string[]
    ) {
      if (!checkout) {
        return;
      }

      const uniqueRevs = [
        ...new Set(
          revParseObjects.filter((object) => !catFileHashes.has(object))
        ),
      ];

      if (uniqueRevs.length > 0) {
        const { buffer, exitCode } = yield* runGitBytes(
          ["cat-file", "--batch-check=%(objectname)"],
          "cat-file --batch-check",
          encoder.encode(`${uniqueRevs.join("\n")}\n`)
        );

        if (exitCode === 0) {
          const lines = buffer.toString("utf-8").split("\n");

          for (const [index, object] of uniqueRevs.entries()) {
            const line = lines[index];

            if (line !== undefined && /^[0-9a-f]{40}$/u.test(line)) {
              catFileHashes.set(object, `${line}\n`);
            }
          }
        }
      }

      const uniqueShows = [
        ...new Set(showObjects.filter((object) => !catFileObjects.has(object))),
      ];

      if (uniqueShows.length > 0) {
        const { buffer, exitCode } = yield* runGitBytes(
          ["cat-file", "--batch"],
          "cat-file --batch",
          encoder.encode(`${uniqueShows.join("\n")}\n`)
        );

        if (exitCode === 0) {
          let position = 0;

          for (const object of uniqueShows) {
            const newline = buffer.indexOf(10, position);

            if (newline === -1) {
              break;
            }

            const header = buffer.subarray(position, newline).toString("utf-8");

            position = newline + 1;

            if (header.endsWith(" missing")) {
              continue;
            }

            const [, kind, sizeText] = header.split(" ");
            const size = Number(sizeText);

            if (!Number.isInteger(size) || size < 0) {
              break;
            }

            const body = buffer
              .subarray(position, position + size)
              .toString("utf-8");

            position += size + 1;

            if (kind === "blob") {
              catFileObjects.set(object, body);
            }
          }
        }
      }
    });

    const lookupFastQuery = Effect.fnUntraced(function* lookupFastQuery(
      args: readonly string[],
      stored: string | undefined
    ) {
      const [cmd, target] = args;

      if (args.length === 2 && cmd === "show" && target !== undefined) {
        return catFileObjects.get(target) ?? null;
      }

      if (args.length === 2 && cmd === "rev-parse" && target !== undefined) {
        return catFileHashes.get(target) ?? null;
      }

      const logMatch = matchLastChangeQuery(args);

      if (logMatch === null) {
        return null;
      }

      const index = yield* revisionLogIndex(logMatch.revision);

      const candidate =
        logMatch.kind === "touch"
          ? index.firstTouch.get(logMatch.sourcePath)
          : index.firstFollow.get(logMatch.sourcePath);

      return !regenerate && candidate !== undefined && candidate === stored
        ? candidate
        : null;
    });

    const queryExact = Effect.fnUntraced(function* queryExact(
      args: readonly string[],
      key: string
    ) {
      const status = yield* spawner.exitCode(command(args)).pipe(
        Effect.mapError(
          (cause) =>
            new GitSnapshotError({
              cause,
              entry: key,
              reason: "Git query failed",
            })
        )
      );

      if (status !== 0) {
        return yield* new GitSnapshotError({
          entry: key,
          reason: "Git query failed",
        });
      }

      return yield* spawner.string(command(args)).pipe(
        Effect.mapError(
          (cause) =>
            new GitSnapshotError({
              cause,
              entry: key,
              reason: "Git query failed",
            })
        )
      );
    });

    const query = Effect.fn("GitSnapshot.query")(function* queryGit(
      args: readonly string[]
    ) {
      const key = JSON.stringify(["rat-stack", ...args]);
      const verified = verifiedQueries.get(key);

      if (verified !== undefined) {
        return verified;
      }

      const stored = queries.get(key);

      if (!regenerate && stored === undefined) {
        return yield* new GitSnapshotError({
          entry: key,
          reason: "Missing snapshot entry",
        });
      }

      if (!checkout) {
        if (stored === undefined) {
          return yield* new GitSnapshotError({
            entry: key,
            reason: "Missing snapshot entry",
          });
        }

        verifiedQueries.set(key, stored);

        return stored;
      }

      const fastActual = yield* lookupFastQuery(args, stored);

      const actual = fastActual ?? (yield* queryExact(args, key));

      if (!regenerate && actual !== stored) {
        return yield* new GitSnapshotError({
          entry: key,
          reason:
            args[0] === "log"
              ? "Snapshot is stale against this tree; history changed, for example by a squash or rebase. History query changed"
              : "Snapshot is stale against this tree; Git query output changed",
        });
      }

      queries.set(key, actual);
      verifiedQueries.set(key, actual);

      return actual;
    });

    const track = Effect.fn("GitSnapshot.track")(function* trackSource(
      sourcePath: string
    ) {
      const verified = verifiedFiles.get(sourcePath);

      if (verified !== undefined) {
        return verified;
      }

      const text = yield* fs.readFileString(path.join(root, sourcePath)).pipe(
        Effect.mapError(
          (cause) =>
            new GitSnapshotError({
              cause,
              entry: sourcePath,
              reason: "Cannot read tracked source",
            })
        )
      );

      const actual = yield* hash(Digest.sha256, text);

      if (!regenerate && files.get(sourcePath) !== actual) {
        return yield* new GitSnapshotError({
          entry: sourcePath,
          reason:
            "Snapshot is stale against this tree; stale or missing source fingerprint",
        });
      }

      files.set(sourcePath, actual);
      verifiedFiles.set(sourcePath, actual);

      return actual;
    });

    const resolve = Effect.fn("GitSnapshot.resolve")(function* resolveSource(
      repo: string,
      commit: string,
      sourcePath: string
    ) {
      if (repo !== "rat-stack") {
        return yield* new GitSnapshotError({
          entry: repo,
          reason: "Unknown snapshot repository",
        });
      }

      if (commit === "HEAD") {
        yield* track(sourcePath);

        return yield* query(["show", `HEAD:${sourcePath}`]);
      }

      yield* track(sourcePath);
      const object = `${commit}:${sourcePath}`;
      const text = yield* query(["show", object]);
      const blob = yield* query(["rev-parse", object]);

      if (
        blob.trim() !==
        (yield* hash(
          Digest.sha1,
          `blob ${encoder.encode(text).length}\0${text}`
        ))
      ) {
        return yield* new GitSnapshotError({
          entry: `${repo}:${object}`,
          reason: "Snapshot blob checksum mismatch",
        });
      }

      return text;
    });

    const repositories = yield* decodeRepositories(codeRepositories(root));

    const sourceLayer = Layer.succeed(
      SourceRepository,
      SourceRepository.of({
        repositories,
        resolve: Effect.fn("SourceRepository.resolve")(
          (repo, commit, sourcePath) =>
            resolve(repo, commit, sourcePath).pipe(
              Effect.mapError(
                (cause) => new SourceFault({ cause, kind: "unavailable" })
              )
            )
        ),
      })
    );

    const save = regenerate
      ? Effect.suspend(() =>
          fs
            .writeFileString(
              path.join(root, snapshotPath),
              `${JSON.stringify({ files: Object.fromEntries([...files].toSorted(([a], [b]) => a.localeCompare(b))), queries: Object.fromEntries([...queries].toSorted(([a], [b]) => a.localeCompare(b))), version: 1 }, null, 2)}\n`
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new GitSnapshotError({
                    cause,
                    entry: snapshotPath,
                    reason: "Snapshot write failed",
                  })
              )
            )
        )
      : Effect.void;

    const verifyFences = Effect.fn("GitSnapshot.verifyFences")(
      function* verifyFences(fences: readonly FenceJob[]) {
        const parsed = yield* Effect.forEach(
          fences,
          (fence) =>
            parseCodeRequest(fence.node, fence.sourcePath).pipe(Effect.result),
          { concurrency: "unbounded" }
        );

        const showObjects: string[] = [];
        const revParseObjects: string[] = [];

        for (const entry of parsed) {
          if (
            Result.isSuccess(entry) &&
            entry.success.reference &&
            entry.success.repo === "rat-stack"
          ) {
            const object = `${entry.success.commit}:${entry.success.path}`;
            showObjects.push(object);

            if (entry.success.commit !== "HEAD") {
              revParseObjects.push(object);
              showObjects.push(`HEAD:${entry.success.path}`);
            }
          }
        }

        yield* prefetchObjects(showObjects, revParseObjects).pipe(
          Effect.ignore
        );

        const failures: string[] = [];

        for (const entry of parsed) {
          if (Result.isFailure(entry)) {
            failures.push(entry.failure.message);
            continue;
          }

          if (!entry.success.reference) {
            continue;
          }

          const resolved = yield* resolve(
            entry.success.repo,
            entry.success.commit,
            entry.success.path
          ).pipe(Effect.asVoid, Effect.result);

          if (Result.isFailure(resolved)) {
            failures.push(
              `${resolved.failure.reason}: ${resolved.failure.entry}`
            );
          }
        }

        if (failures.length > 0) {
          return yield* new GitSnapshotError({
            entry: failures.join("\n"),
            reason: "Code snapshot preflight failed",
          });
        }

        return failures;
      }
    );

    return { query, resolve, save, sourceLayer, track, verifyFences };
  }
);
