import { NodeCrypto, NodeSocketServer } from "@effect/platform-node";
import { toRpc } from "@rat-stack/capability";
import { Context, Effect, Layer, Option, Queue, Ref } from "effect";
import type { Duration } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import {
  claimEndpoint,
  endpointAt,
  endpointFor,
  restrictSocket,
} from "./endpoint.js";
import { warmEngineLayer } from "./engine.js";
import type { EngineOptions } from "./engine.js";
import { EndpointUnavailable } from "./errors/endpoint-unavailable.js";
import { processStartTime } from "./process-identity.js";
import { WarmCheck, warmCheckCapabilities } from "./warm-check.js";

export interface ServerOptions extends EngineOptions {
  readonly directory?: string | undefined;
  readonly idleAfter?: Duration.Input | undefined;
}

const withActivity = Effect.fnUntraced(function* withActivity(
  service: WarmCheck["Service"],
  idleAfter: Duration.Input
) {
  const activity = yield* Queue.sliding<"touched">(1);
  const running = yield* Ref.make(0);

  const track = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Ref.update(running, (count) => count + 1),
      () => work,
      () =>
        Ref.update(running, (count) => count - 1).pipe(
          Effect.andThen(Queue.offer(activity, "touched"))
        )
    );

  const idle = Queue.take(activity).pipe(
    Effect.timeoutOption(idleAfter),
    Effect.zipWith(
      Ref.get(running),
      (touched, count) => Option.isSome(touched) || count > 0
    ),
    Effect.repeat({ while: (busy) => busy }),
    Effect.asVoid
  );

  return {
    idle,
    service: WarmCheck.of({
      checkTypes: Effect.fn("WarmCheckServer.checkTypes")((input) =>
        track(service.checkTypes(input))
      ),
      findSymbol: Effect.fn("WarmCheckServer.findSymbol")((input) =>
        track(service.findSymbol(input))
      ),
      readSymbol: Effect.fn("WarmCheckServer.readSymbol")((input) =>
        track(service.readSymbol(input))
      ),
      status: service.status,
    }),
  };
});

const rpc = toRpc(warmCheckCapabilities);

export const warmCheckServer = Effect.fn("WarmCheck.serve")(
  function* warmCheckServer(options: ServerOptions) {
    const crypto = yield* Layer.build(NodeCrypto.layer);

    const endpoint =
      options.directory === undefined
        ? yield* endpointFor(options.root).pipe(Effect.provideContext(crypto))
        : yield* endpointAt(options.directory);

    const startedAt = yield* processStartTime(process.pid);

    if (Option.isNone(startedAt)) {
      return yield* new EndpointUnavailable({ directory: endpoint.directory });
    }

    yield* claimEndpoint(endpoint, {
      pid: process.pid,
      startedAt: startedAt.value,
    });

    const engine = Context.get(
      yield* Layer.build(warmEngineLayer(options)),
      WarmCheck
    );

    const { idle, service } = yield* withActivity(
      engine,
      options.idleAfter ?? "10 minutes"
    );

    yield* Layer.build(
      RpcServer.layer(rpc.group).pipe(
        Layer.provide(rpc.layer),
        Layer.provide(Layer.succeed(WarmCheck, service)),
        Layer.provide(RpcServer.layerProtocolSocketServer),
        Layer.provide(RpcSerialization.layerNdjson),
        Layer.provide(NodeSocketServer.layer({ path: endpoint.socket }))
      )
    );

    yield* restrictSocket(endpoint);

    return { endpoint, idle, service };
  }
);

export type WarmCheckServer = Effect.Success<
  ReturnType<typeof warmCheckServer>
>;
