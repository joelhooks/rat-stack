import { NodeCrypto, NodeSocket } from "@effect/platform-node";
import { toRpcGroup } from "@rat-stack/capability/rpc-group";
import {
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import type { Duration } from "effect";
import type { Digest } from "effect/crypto";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { findCheckout } from "./checkout.js";
import { warmCheckContracts } from "./contracts.js";
import { endpointFor, liveOwner, prepareEndpoint } from "./endpoint.js";
import type { Endpoint } from "./endpoint.js";
import { coldEngineLayer } from "./engine.js";
import { signalVerified } from "./process-identity.js";
import { WarmCheck } from "./warm-check.js";

export interface ClientOptions {
  readonly callTimeout?: Duration.Input | undefined;
  readonly root?: string | undefined;
  readonly startServer?: boolean | undefined;
  readonly startTimeout?: Duration.Input | undefined;
}

const { group } = toRpcGroup(warmCheckContracts);

const connect = Effect.fnUntraced(function* connect({ socket }: Endpoint) {
  const transport = yield* Layer.build(
    RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
      Layer.provide(NodeSocket.layerNet({ path: socket })),
      Layer.provide(RpcSerialization.layerNdjson)
    )
  );

  return yield* RpcClient.make(group).pipe(Effect.provideContext(transport));
});

const isTransportFailure = Schema.is(
  Schema.Union([RpcClientError.RpcClientError, Socket.SocketError])
);

type Client = Effect.Success<ReturnType<typeof connect>>;

const serverEntry = () => import.meta.resolve("#serve");

const startServer = Effect.fn("WarmCheck.startServer")(function* startServer(
  root: string,
  endpoint: Endpoint,
  startTimeout: Duration.Input
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  yield* prepareEndpoint(endpoint);
  const entry = yield* path.fromFileUrl(new URL(serverEntry()));

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [entry, root, endpoint.directory], {
      cwd: root,
      detached: true,
      stderr: "ignore",
      stdin: "ignore",
    })
  );

  const announced = yield* handle.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runHead,
    Effect.timeoutOption(startTimeout),
    Effect.map(Option.flatten)
  );

  if (Option.isSome(announced)) {
    yield* Effect.asVoid(handle.unref);
  }

  return Option.isSome(announced);
}, Effect.scoped);

const stopOwner = Effect.fnUntraced(function* stopOwner(endpoint: Endpoint) {
  const owner = yield* liveOwner(endpoint);

  return Option.isSome(owner) && (yield* signalVerified(owner.value));
});

export const stopWarmCheck = Effect.fn("WarmCheck.stop")(
  function* stopWarmCheck(root: string) {
    return yield* stopOwner(yield* endpointFor(yield* findCheckout(root)));
  },
  Effect.provide(NodeCrypto.layer)
);

const makeClient = Effect.fnUntraced(function* makeClient({
  callTimeout = "5 minutes",
  root: chosenRoot,
  startServer: mayStart = true,
  startTimeout = "20 seconds",
}: ClientOptions) {
  const platform = yield* Effect.context<
    | ChildProcessSpawner.ChildProcessSpawner
    | Digest.Digest
    | FileSystem.FileSystem
    | Path.Path
  >();

  const place = Effect.gen(function* place() {
    const root = yield* findCheckout(chosenRoot ?? process.cwd());

    return { endpoint: yield* endpointFor(root), root };
  });

  const isListening = Effect.fnUntraced(function* isListening({
    socket,
  }: Endpoint) {
    const fs = yield* FileSystem.FileSystem;

    return yield* fs.exists(socket).pipe(Effect.orElseSucceed(() => false));
  });

  const ensureServer = Effect.fnUntraced(function* ensureServer(
    root: string,
    endpoint: Endpoint
  ) {
    const owner = yield* liveOwner(endpoint);

    if (Option.isSome(owner) && (yield* isListening(endpoint))) {
      return true;
    }

    return (
      mayStart &&
      (yield* startServer(root, endpoint, startTimeout).pipe(
        Effect.orElseSucceed(() => false)
      ))
    );
  });

  const ask = Effect.fnUntraced(function* ask<A, E, E2>(
    call: (client: Client) => Effect.Effect<A, E>,
    coldly: (service: WarmCheck["Service"]) => Effect.Effect<A, E2>,
    startsServer = true
  ) {
    const { endpoint, root } = yield* place;

    const ready = startsServer
      ? yield* ensureServer(root, endpoint)
      : Option.isSome(yield* liveOwner(endpoint)) &&
        (yield* isListening(endpoint));

    const answer = ready
      ? yield* connect(endpoint).pipe(
          Effect.flatMap(call),
          Effect.scoped,
          Effect.timeoutOption(callTimeout),
          Effect.catchIf(isTransportFailure, () =>
            Effect.succeed(Option.none<A>())
          )
        )
      : Option.none<A>();

    if (Option.isSome(answer)) {
      return answer.value;
    }

    if (ready) {
      yield* stopOwner(endpoint);
    }

    return yield* WarmCheck.use(coldly).pipe(
      Effect.provide(
        coldEngineLayer(
          { root },
          "No warm compiler is running for this checkout."
        )
      )
    );
  }, Effect.provideContext(platform));

  return WarmCheck.of({
    checkTypes: Effect.fn("WarmCheck.checkTypes")((input) =>
      ask(
        (client) => client.check_types(input),
        (service) => service.checkTypes(input)
      )
    ),
    findSymbol: Effect.fn("WarmCheck.findSymbol")((input) =>
      ask(
        (client) => client.find_symbol(input),
        (service) => service.findSymbol(input)
      )
    ),
    readSymbol: Effect.fn("WarmCheck.readSymbol")((input) =>
      ask(
        (client) => client.read_symbol(input),
        (service) => service.readSymbol(input)
      )
    ),
    status: ask(
      (client) => client.warm_status({}),
      (service) => service.status,
      false
    ).pipe(Effect.orDie),
  });
});

export const warmCheckLayerWith = (options: ClientOptions) =>
  Layer.effect(WarmCheck, makeClient(options)).pipe(
    Layer.provide(NodeCrypto.layer)
  );

export const warmCheckLayer = warmCheckLayerWith({});
