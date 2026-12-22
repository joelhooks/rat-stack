import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import {
  Clock,
  Duration,
  Effect,
  Queue,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect";
import type { Cause } from "effect";

import { DeskServer } from "./desk-server.ts";
import { placeFrame } from "./inbox.ts";
import { LinkLost } from "./link-lost.ts";
import { LinkEvent, LiveLink } from "./live-link.ts";
import type { LinkStream } from "./live-link.ts";
import { DeskMessage } from "./message.ts";

const decodeFrame = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InboxStreamFrame)
);

const heartbeatReply = "pong";

const longestSilence = "50 seconds";

const longestWait = Duration.seconds(30);

const backoff = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, longestWait))
  ),
  Schedule.jittered
);

type SyncMessage = typeof DeskMessage.Type;

const lost = () => Stream.fail(new LinkLost({}));

const followInbox = Effect.fnUntraced(function* followInbox(
  queue: Queue.Queue<SyncMessage, Cause.Done>
) {
  const server = yield* DeskServer;
  const live = yield* LiveLink;
  const cursor = yield* Ref.make(0);

  const receive = Effect.fnUntraced(function* receive(text: string) {
    const frame = yield* decodeFrame(text).pipe(
      Effect.tapError(() => Ref.set(cursor, 0)),
      Effect.mapError((cause) => new LinkLost({ cause }))
    );

    const place = placeFrame(yield* Ref.get(cursor), frame);

    if (place === "apply") {
      yield* Ref.set(cursor, frame.cursor);

      yield* Queue.offer(
        queue,
        DeskMessage.ReceivedFrame({
          frame,
          at: yield* Clock.currentTimeMillis,
        })
      );
    }

    return yield* place === "gap" ? Effect.fail(new LinkLost({})) : Effect.void;
  });

  const follow = Effect.fnUntraced(function* follow(
    link: LinkStream,
    wasOpen: Ref.Ref<boolean>
  ) {
    yield* link.pipe(
      Stream.runForEach(
        LinkEvent.match({
          Opened: () =>
            Ref.set(wasOpen, true).pipe(
              Effect.andThen(Queue.offer(queue, DeskMessage.OpenedLink()))
            ),
          Received: ({ text }) =>
            text === heartbeatReply ? Effect.void : receive(text),
        })
      )
    );

    return yield* new LinkLost({});
  });

  const connect = Effect.gen(function* connect() {
    const wasOpen = yield* Ref.make(false);
    const ticket = yield* server.ticket;

    const overSocket = follow(
      live
        .socket(ticket, yield* Ref.get(cursor))
        .pipe(Stream.timeoutOrElse({ duration: longestSilence, orElse: lost })),
      wasOpen
    );

    const overEvents = Ref.get(cursor).pipe(
      Effect.flatMap((since) => follow(live.events(since), wasOpen))
    );

    yield* overSocket.pipe(
      Effect.catchTag("LinkLost", (error) =>
        Ref.get(wasOpen).pipe(
          Effect.flatMap((open) => (open ? Effect.fail(error) : overEvents))
        )
      ),
      Effect.catchTag("LinkLost", (error) =>
        Ref.get(wasOpen).pipe(
          Effect.flatMap((open) =>
            open
              ? Queue.offer(queue, DeskMessage.LostLink())
              : Effect.fail(error)
          )
        )
      )
    );
  });

  const stayConnected = connect.pipe(
    Effect.tapErrorTag("LinkLost", () =>
      Queue.offer(queue, DeskMessage.LostLink())
    ),
    Effect.catchTag("SignInNeeded", () =>
      Queue.offer(queue, DeskMessage.LostSignIn()).pipe(
        Effect.andThen(Effect.never)
      )
    ),
    Effect.retry(backoff),
    Effect.orDie
  );

  yield* stayConnected.pipe(
    Effect.raceFirst(live.returned.pipe(Stream.take(1), Stream.runDrain)),
    Effect.repeat(Schedule.spaced("1 second"))
  );
});

export const inboxMessages = Stream.callback<
  SyncMessage,
  never,
  DeskServer | LiveLink
>(followInbox);
