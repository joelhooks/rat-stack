import {
  Deferred,
  Effect,
  FiberSet,
  Option,
  Path,
  Queue,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CompilerSessionFailed } from "./errors/compiler-session-failed.js";

const Message = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
    id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
    method: Schema.optionalKey(Schema.String),
    params: Schema.optionalKey(Schema.Unknown),
    result: Schema.optionalKey(Schema.Unknown),
  })
);

const decodeMessage = Schema.decodeUnknownEffect(Message);

const ConfigurationRequest = Schema.Struct({
  items: Schema.Array(Schema.Unknown),
});

const decodeConfigurationRequest =
  Schema.decodeUnknownOption(ConfigurationRequest);

const headerEnd = new TextEncoder().encode("\r\n\r\n");

const indexOfHeaderEnd = (bytes: Uint8Array) => {
  for (let index = 0; index + 3 < bytes.length; index += 1) {
    if (headerEnd.every((byte, offset) => bytes[index + offset] === byte)) {
      return index;
    }
  }

  return -1;
};

interface OutgoingMessage {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: Schema.JsonObject;
  readonly result?: Schema.Json;
}

const frame = (fields: OutgoingMessage) => {
  const body = new TextEncoder().encode(
    JSON.stringify({ jsonrpc: "2.0", ...fields })
  );

  const head = new TextEncoder().encode(
    `Content-Length: ${body.length}\r\n\r\n`
  );

  const bytes = new Uint8Array(head.length + body.length);
  bytes.set(head);
  bytes.set(body, head.length);

  return bytes;
};

export const splitFrames = (buffer: Uint8Array) => {
  const bodies: string[] = [];
  let rest = buffer;

  while (true) {
    const end = indexOfHeaderEnd(rest);

    if (end === -1) {
      return { bodies, rest };
    }

    const header = new TextDecoder().decode(rest.subarray(0, end));

    const size = Number(
      /Content-Length: (?<size>\d+)/iu.exec(header)?.groups?.size
    );

    const start = end + headerEnd.length;

    if (rest.length < start + size) {
      return { bodies, rest };
    }

    bodies.push(new TextDecoder().decode(rest.subarray(start, start + size)));
    rest = rest.subarray(start + size);
  }
};

const joinBytes = (left: Uint8Array, right: Uint8Array) => {
  const bytes = new Uint8Array(left.length + right.length);
  bytes.set(left);
  bytes.set(right, left.length);

  return bytes;
};

export const FileChange = { changed: 2, created: 1, deleted: 3 } as const;

export interface FileEvent {
  readonly file: string;
  readonly type: (typeof FileChange)[keyof typeof FileChange];
}

const PulledDiagnostics = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        code: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
        severity: Schema.optionalKey(Schema.Int),
      })
    )
  ),
  kind: Schema.Literal("full"),
});

const decodePulled = Schema.decodeUnknownEffect(PulledDiagnostics);

const ApiSession = Schema.Struct({ pipe: Schema.String });

const decodeApiSession = Schema.decodeUnknownEffect(ApiSession);

const Initialized = Schema.Struct({
  serverInfo: Schema.Struct({ version: Schema.String }),
});

const decodeInitialized = Schema.decodeUnknownEffect(Initialized);

const errorSeverity = 1;

const unreadable = (operation: string) => (cause: Schema.SchemaError) =>
  new CompilerSessionFailed({ cause, operation });

export const startLanguageServer = Effect.fn("WarmCheck.startLanguageServer")(
  function* startLanguageServer(root: string, compiler: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const outgoing = yield* Queue.unbounded<Uint8Array>();
    const gone = yield* Deferred.make<never, CompilerSessionFailed>();
    const run = yield* FiberSet.makeRuntime();

    const waiting = new Map<
      number | string,
      Deferred.Deferred<unknown, CompilerSessionFailed>
    >();

    let lastId = 0;

    const handle = yield* spawner
      .spawn(
        ChildProcess.make(compiler, ["--lsp", "--stdio"], {
          cwd: root,
          forceKillAfter: "2 seconds",
          stderr: "ignore",
          stdin: "pipe",
        })
      )
      .pipe(
        Effect.mapError(
          (cause) => new CompilerSessionFailed({ cause, operation: "start" })
        )
      );

    const send = (fields: OutgoingMessage) =>
      Queue.offer(outgoing, frame(fields));

    const receive = Effect.fnUntraced(function* receive(body: string) {
      const message = yield* decodeMessage(body);

      if (message.id === undefined) {
        return;
      }

      if (message.method !== undefined) {
        const result =
          message.method === "workspace/configuration"
            ? Option.match(decodeConfigurationRequest(message.params), {
                onNone: () => null,
                onSome: ({ items }) => items.map(() => null),
              })
            : null;

        yield* send({ id: message.id, result });

        return;
      }

      const waiter = waiting.get(message.id);
      waiting.delete(message.id);

      if (waiter !== undefined) {
        yield* message.error === undefined
          ? Deferred.succeed(waiter, message.result)
          : Deferred.fail(
              waiter,
              new CompilerSessionFailed({
                cause: message.error.message,
                operation: "request",
              })
            );
      }
    });

    run(
      Stream.fromQueue(outgoing).pipe(Stream.run(handle.stdin), Effect.ignore)
    );

    run(
      handle.stdout.pipe(
        Stream.mapAccum(
          () => new Uint8Array(),
          (held: Uint8Array, chunk) => {
            const { bodies, rest } = splitFrames(joinBytes(held, chunk));

            return [rest, bodies] as const;
          }
        ),
        Stream.runForEach(receive),
        Effect.exit,
        Effect.andThen(
          Deferred.fail(
            gone,
            new CompilerSessionFailed({
              cause: "the compiler process ended",
              operation: "request",
            })
          )
        )
      )
    );

    const request = Effect.fnUntraced(function* request(
      method: string,
      params: Schema.JsonObject
    ) {
      lastId += 1;
      const id = lastId;
      const waiter = yield* Deferred.make<unknown, CompilerSessionFailed>();
      waiting.set(id, waiter);
      yield* send({ id, method, params });

      return yield* Effect.raceFirst(
        Deferred.await(waiter),
        Deferred.await(gone)
      ).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(id))));
    });

    const uriOf = (file: string) =>
      path.toFileUrl(file).pipe(
        Effect.map((url) => url.href),
        Effect.mapError(
          (cause) => new CompilerSessionFailed({ cause, operation: "path" })
        )
      );

    const rootUri = yield* uriOf(root);

    const { serverInfo } = yield* request("initialize", {
      capabilities: {
        textDocument: { diagnostic: { relatedDocumentSupport: true } },
        workspace: { didChangeWatchedFiles: { dynamicRegistration: true } },
      },
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ name: "checkout", uri: rootUri }],
    }).pipe(
      Effect.flatMap((result) =>
        decodeInitialized(result).pipe(
          Effect.mapError(unreadable("initialize"))
        )
      )
    );

    yield* send({ method: "initialized", params: {} });

    const { pipe } = yield* request("custom/initializeAPISession", {}).pipe(
      Effect.flatMap((result) =>
        decodeApiSession(result).pipe(
          Effect.mapError(unreadable("API session"))
        )
      )
    );

    const notify = Effect.fnUntraced(function* notify(
      events: readonly FileEvent[]
    ) {
      const changes = yield* Effect.forEach(
        events,
        ({ file, type }) =>
          uriOf(file).pipe(Effect.map((uri) => ({ type, uri }))),
        { concurrency: 32 }
      );

      if (changes.length > 0) {
        yield* send({
          method: "workspace/didChangeWatchedFiles",
          params: { changes },
        });
      }
    });

    const pullErrors = Effect.fnUntraced(function* pullErrors(file: string) {
      const result = yield* request("textDocument/diagnostic", {
        textDocument: { uri: yield* uriOf(file) },
      });

      const { items = [] } = yield* decodePulled(result).pipe(
        Effect.mapError(unreadable("diagnostic pull"))
      );

      return items.flatMap(({ code, severity }) =>
        severity === errorSeverity ? [Number(code)] : []
      );
    });

    return {
      isRunning: handle.isRunning.pipe(Effect.orElseSucceed(() => false)),
      notify,
      pid: Number(handle.pid),
      pipe,
      pullErrors,
      version: serverInfo.version,
      whenGone: Deferred.await(gone),
    };
  }
);

export type LanguageServer = Effect.Success<
  ReturnType<typeof startLanguageServer>
>;
