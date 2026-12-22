import {
  Cause,
  Context,
  Effect,
  Layer,
  Queue,
  Schedule,
  Schema,
  Stream,
} from "effect";

import { LinkLost } from "./link-lost.ts";

export const LinkEvent = Schema.TaggedUnion({
  Opened: {},
  Received: { text: Schema.String },
});

export type LinkStream = Stream.Stream<typeof LinkEvent.Type, LinkLost>;

export interface LiveLinkService {
  readonly socket: (ticket: string, since: number) => LinkStream;
  readonly events: (since: number) => LinkStream;
  readonly returned: Stream.Stream<unknown>;
}

const opened = LinkEvent.cases.Opened.make({});

const socketAddress = (
  { host, protocol }: Location,
  ticket: string,
  since: number
) =>
  `${protocol === "https:" ? "wss:" : "ws:"}//${host}/ws?ticket=${encodeURIComponent(ticket)}&since=${String(since)}`;

const listen = (
  source: EventSource | WebSocket,
  queue: Queue.Enqueue<typeof LinkEvent.Type, Cause.Done | LinkLost>
) => {
  const lose = () => {
    Queue.failCauseUnsafe(queue, Cause.fail(new LinkLost({})));
  };

  source.addEventListener("open", () => {
    Queue.offerUnsafe(queue, opened);
  });

  source.addEventListener("message", (event) => {
    if (event instanceof MessageEvent) {
      Queue.offerUnsafe(
        queue,
        LinkEvent.cases.Received.make({ text: String(event.data) })
      );
    }
  });

  source.addEventListener("error", lose);
  source.addEventListener("close", lose);
};

const openLink = <Source extends EventSource | WebSocket>(
  connect: () => Source,
  whileOpen: (source: Source) => Effect.Effect<unknown> = () => Effect.never
): LinkStream =>
  Stream.callback((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const source = connect();
        listen(source, queue);

        return source;
      }),
      (source) =>
        Effect.sync(() => {
          source.close();
        })
    ).pipe(Effect.flatMap(whileOpen))
  );

const keepAwake = (socket: WebSocket) =>
  Effect.sync(() => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send("ping");
    }
  }).pipe(Effect.repeat(Schedule.spaced("20 seconds")));

export class LiveLink extends Context.Service<LiveLink, LiveLinkService>()(
  "@rat-stack/decision-server/client/web-desk/live-link/LiveLink"
) {
  static readonly layer = Layer.sync(LiveLink, () => ({
    socket: (ticket, since) =>
      openLink(
        () => new WebSocket(socketAddress(location, ticket, since)),
        keepAwake
      ),
    events: (since) =>
      openLink(() => new EventSource(`/stream?since=${String(since)}`)),
    returned: Stream.merge(
      Stream.fromEventListener(document, "visibilitychange").pipe(
        Stream.filter(() => document.visibilityState === "visible")
      ),
      Stream.fromEventListener(window, "online")
    ),
  }));
}
