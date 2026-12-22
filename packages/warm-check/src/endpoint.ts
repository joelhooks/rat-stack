import { Config, Effect, FileSystem, Option, Path, Schema } from "effect";
import type { PlatformError } from "effect";
import { Digest } from "effect/crypto";

import { AlreadyServed } from "./errors/already-served.js";
import { EndpointUnavailable } from "./errors/endpoint-unavailable.js";
import { ProcessIdentitySchema, isSameProcess } from "./process-identity.js";
import type { ProcessIdentity } from "./process-identity.js";

const ownerOnlyDirectory = 0o700;

const ownerOnlyFile = 0o600;

const permissionRange = 0o1000;

const keyLength = 24;

export interface Endpoint {
  readonly directory: string;
  readonly log: string;
  readonly record: string;
  readonly socket: string;
}

const ProcessRecord = Schema.fromJsonString(ProcessIdentitySchema);

const decodeRecord = Schema.decodeUnknownOption(ProcessRecord);

const encodeRecord = Schema.encodeSync(ProcessRecord);

const runtimeParent = Effect.gen(function* runtimeParent() {
  const path = yield* Path.Path;

  const runtime = yield* Config.String("XDG_RUNTIME_DIR").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>())
  );

  const temporary = yield* Config.String("TMPDIR").pipe(
    Config.withDefault("/tmp"),
    Effect.orElseSucceed(() => "/tmp")
  );

  const uid = process.getuid?.() ?? 0;

  return runtime.pipe(
    Option.filter((value) => path.isAbsolute(value)),
    Option.match({
      onNone: () => path.join(temporary, `rat-warm-check-${uid}`),
      onSome: (value) => path.join(value, "rat-warm-check"),
    })
  );
});

export const endpointAt = Effect.fnUntraced(function* endpointAt(
  directory: string
) {
  const path = yield* Path.Path;

  return {
    directory,
    log: path.join(directory, "log"),
    record: path.join(directory, "process.json"),
    socket: path.join(directory, "socket"),
  } satisfies Endpoint;
});

export const endpointFor = Effect.fnUntraced(function* endpointFor(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const checkout = yield* fs
    .realPath(root)
    .pipe(Effect.orElseSucceed(() => root));

  const key = yield* digest.digestHex(
    Digest.sha256,
    new TextEncoder().encode(checkout)
  );

  return yield* endpointAt(
    path.join(yield* runtimeParent, key.slice(0, keyLength))
  );
});

const isPrivate = Effect.fnUntraced(function* isPrivate(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.lstat(directory).pipe(Effect.option);

  return Option.exists(
    info,
    ({ mode, type, uid }) =>
      type === "Directory" &&
      mode % permissionRange === ownerOnlyDirectory &&
      Option.contains(uid, process.getuid?.() ?? 0)
  );
});

export const prepareEndpoint = Effect.fnUntraced(function* prepareEndpoint({
  directory,
}: Endpoint) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Effect.forEach(
    [path.dirname(directory), directory],
    (folder) =>
      fs.makeDirectory(folder, { mode: ownerOnlyDirectory }).pipe(
        Effect.ignore,
        Effect.andThen(isPrivate(folder)),
        Effect.filterOrFail(
          (safe) => safe,
          () => new EndpointUnavailable({ directory: folder })
        )
      ),
    { discard: true }
  );
});

export const readRecord = Effect.fnUntraced(function* readRecord({
  record,
}: Endpoint) {
  const fs = yield* FileSystem.FileSystem;

  return decodeRecord(
    yield* fs.readFileString(record).pipe(Effect.orElseSucceed(() => ""))
  );
});

export const liveOwner = Effect.fnUntraced(function* liveOwner(
  endpoint: Endpoint
) {
  const recorded = yield* readRecord(endpoint);

  return Option.isSome(recorded) && (yield* isSameProcess(recorded.value))
    ? recorded
    : Option.none<ProcessIdentity>();
});

export const claimEndpoint = Effect.fn("WarmCheck.claimEndpoint")(
  function* claimEndpoint(endpoint: Endpoint, identity: ProcessIdentity) {
    const fs = yield* FileSystem.FileSystem;
    yield* prepareEndpoint(endpoint);

    const unavailable = (cause: PlatformError.PlatformError) =>
      new EndpointUnavailable({ cause, directory: endpoint.directory });

    const refuseLiveOwner = liveOwner(endpoint).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: ({ pid }) => Effect.fail(new AlreadyServed({ pid })),
        })
      )
    );

    const release = Effect.gen(function* release() {
      const recorded = yield* readRecord(endpoint);

      if (Option.exists(recorded, ({ pid }) => pid === identity.pid)) {
        yield* fs.remove(endpoint.record, { force: true });
        yield* fs.remove(endpoint.socket, { force: true });
      }
    }).pipe(Effect.ignore);

    yield* Effect.acquireRelease(
      Effect.gen(function* claim() {
        yield* refuseLiveOwner;
        yield* fs
          .remove(endpoint.record, { force: true })
          .pipe(Effect.mapError(unavailable));
        yield* fs
          .writeFileString(endpoint.record, encodeRecord(identity), {
            flag: "wx",
            mode: ownerOnlyFile,
          })
          .pipe(
            Effect.tapError(() => refuseLiveOwner),
            Effect.catchTag("PlatformError", (cause) =>
              Effect.fail(unavailable(cause))
            )
          );
        yield* fs
          .remove(endpoint.socket, { force: true })
          .pipe(Effect.mapError(unavailable));
      }),
      () => release
    );
  }
);

export const restrictSocket = Effect.fnUntraced(function* restrictSocket({
  directory,
  socket,
}: Endpoint) {
  const fs = yield* FileSystem.FileSystem;

  yield* fs
    .chmod(socket, ownerOnlyFile)
    .pipe(
      Effect.mapError((cause) => new EndpointUnavailable({ cause, directory }))
    );
});
