import { InboxUnavailable } from "@rat-stack/decision-domain/inbox-unavailable.rejection";
import {
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { InboxChange, InboxFeed } from "./inbox-feed.ts";
import InboxHub, { hubName } from "./inbox-hub.ts";
import type { HubPort } from "./routes.ts";
import { sseFrame, sseKeepAlive } from "./sse.ts";

const encodeChanges = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(InboxChange))
);

export const InboxFeedLive = Layer.effect(
  InboxFeed,
  Effect.gen(function* inboxFeed() {
    const hubs = yield* InboxHub;

    return {
      publish: Effect.fn("InboxFeed.publish")(
        function* publish(changes) {
          yield* hubs.getByName(hubName).publish(yield* encodeChanges(changes));
        },
        Effect.catchCause((cause) =>
          Effect.fail(new InboxUnavailable({ operation: "publish", cause }))
        )
      ),
    };
  })
);

interface HubSocket {
  readonly accept: () => void;
  readonly addEventListener: (
    type: "close" | "error" | "message",
    listener: (event: { readonly data?: unknown }) => void
  ) => void;
  readonly close: (code: number, reason: string) => void;
}

const isHubSocket = (value: unknown): value is HubSocket =>
  Predicate.hasProperty(value, "accept") &&
  Predicate.isFunction(value.accept) &&
  Predicate.hasProperty(value, "addEventListener") &&
  Predicate.isFunction(value.addEventListener);

const socketOf = ({ body }: HttpServerResponse.HttpServerResponse) => {
  const native =
    Predicate.isTagged(body, "Raw") && Predicate.hasProperty(body, "body")
      ? body.body
      : undefined;

  return Predicate.hasProperty(native, "webSocket") &&
    isHubSocket(native.webSocket)
    ? Option.some(native.webSocket)
    : Option.none<HubSocket>();
};

const joinRequest = (since: number | undefined) =>
  HttpServerRequest.fromWeb(
    new Request(
      `https://hub.invalid/${since === undefined ? "" : `?since=${String(since)}`}`,
      { headers: { upgrade: "websocket" } }
    )
  );

const framesOf = (socket: HubSocket) =>
  Stream.callback<string>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          socket.addEventListener("message", ({ data }) => {
            if (Predicate.isString(data) && !Queue.offerUnsafe(queue, data)) {
              Queue.endUnsafe(queue);
            }
          });

          socket.addEventListener("close", () => {
            Queue.endUnsafe(queue);
          });

          socket.addEventListener("error", () => {
            Queue.endUnsafe(queue);
          });

          socket.accept();
        }),
        () =>
          Effect.sync(() => {
            socket.close(1000, "Reader left.");
          })
      ),
    { bufferSize: 1024, strategy: "dropping" }
  );

const unavailable = HttpServerResponse.empty({ status: 503 });

export const hubClient = Effect.gen(function* hubClient() {
  const hubs = yield* InboxHub;

  const join = Effect.fn("HubClient.join")((since: number | undefined) =>
    hubs.getByName(hubName).fetch(joinRequest(since)).pipe(Effect.orDie)
  );

  const client: HubPort = {
    cursor: Effect.suspend(() => hubs.getByName(hubName).cursor()),
    mintTicket: Effect.suspend(() => hubs.getByName(hubName).mintTicket()),
    redeemTicket: (ticket) => hubs.getByName(hubName).redeemTicket(ticket),
    socket: join,
    stream: Effect.fn("HubClient.stream")(function* stream(since) {
      const joined = socketOf(yield* join(since));

      return Option.match(joined, {
        onNone: () => unavailable,
        onSome: (webSocket) =>
          HttpServerResponse.stream(
            framesOf(webSocket).pipe(
              Stream.map(sseFrame),
              Stream.merge(sseKeepAlive, { haltStrategy: "left" }),
              Stream.encodeText
            ),
            { contentType: "text/event-stream" }
          ),
      });
    }),
  };

  return client;
});
