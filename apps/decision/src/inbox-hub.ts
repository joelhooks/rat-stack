import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Schema, Semaphore } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { openHubLedger } from "./hub-ledger.ts";
import { InboxChange } from "./inbox-feed.ts";
import { sinceOf } from "./stream-cursor.ts";

export const hubName = "inbox";

const decodeChanges = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(InboxChange))
);

const restart = "Reconnect with your last cursor.";

export default class InboxHub extends Cloudflare.DurableObject<InboxHub>()(
  "InboxHub",
  Effect.gen(function* declareInboxHub() {
    const state = yield* Cloudflare.DurableObjectState;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
    return Effect.gen(function* startInboxHub() {
      const runtime = yield* Effect.context<RuntimeContext>();

      const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
        effect.pipe(Effect.provideContext(runtime));

      const ledger = yield* openHubLedger({
        exec: (query, ...parameters) =>
          run(
            state.storage.sql
              .exec(query, ...parameters)
              .pipe(Effect.flatMap((cursor) => cursor.toArray()))
          ),
        transaction: (effect) =>
          run(
            state.storage
              .transaction(effect)
              .pipe(Effect.catchTag("DurableObjectStorageError", Effect.die))
          ),
      });

      const inOrder = yield* Semaphore.make(1);

      const send = Effect.fnUntraced(function* send(
        socket: Cloudflare.WebSocket,
        frames: readonly string[]
      ) {
        yield* Effect.forEach(frames, (frame) => socket.send(frame), {
          discard: true,
        }).pipe(
          Effect.catchCause(() =>
            socket.close(1011, restart).pipe(Effect.ignoreCause)
          )
        );
      });

      return {
        publish: Effect.fn("InboxHub.publish")(function* publish(
          changes: string
        ) {
          const decoded = yield* decodeChanges(changes).pipe(Effect.orDie);

          yield* inOrder.withPermit(
            Effect.gen(function* fanOut() {
              const frames = yield* ledger.publish(decoded);

              yield* Effect.forEach(
                yield* run(state.getWebSockets()),
                (socket) => send(socket, frames),
                { discard: true }
              );
            })
          );
        }),
        cursor: () => ledger.cursor,
        mintTicket: () => ledger.mintTicket(),
        redeemTicket: (ticket: string) => ledger.redeemTicket(ticket),
        fetch: Effect.gen(function* openSocket() {
          const request = yield* HttpServerRequest.HttpServerRequest;

          if (request.headers.upgrade?.toLowerCase() !== "websocket") {
            return HttpServerResponse.empty({ status: 426 });
          }

          return yield* inOrder.withPermit(
            Effect.gen(function* joinInOrder() {
              const frames = yield* ledger.catchUp(sinceOf(request));
              const [response, socket] = yield* Cloudflare.upgrade();
              yield* send(socket, frames);

              return response;
            })
          );
        }),
        webSocketMessage: Effect.fn("InboxHub.webSocketMessage")(
          function* answerPing(
            socket: Cloudflare.WebSocket,
            message: ArrayBuffer | string
          ) {
            yield* message === "ping"
              ? socket.send("pong").pipe(Effect.ignoreCause)
              : Effect.void;
          }
        ),
        webSocketClose: Effect.fn("InboxHub.webSocketClose")(
          (socket: Cloudflare.WebSocket) =>
            socket.close(1000, "Closed.").pipe(Effect.ignoreCause)
        ),
      };
    });
  })
) {}
